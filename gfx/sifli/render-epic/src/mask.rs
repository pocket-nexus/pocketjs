//! CPU construction of A8 coverage planes for glyph runs and alpha-only
//! textures. The formulas match the core rasterizer's coverage and sampling
//! so a hardware A8 blend reproduces the software result.
//!
//! A plane is addressed through a `window`: the physical rectangle whose
//! top-left corner is byte 0 of the plane, `stride` bytes per row. Executors
//! hand out planes smaller than the target, so callers split large runs into
//! windows that fit.

use pocket_drivers::{FontView, TexView};
use pocket_raster::{coverage_index, linear_sample_coordinates};
use pocket_render::glyph_pages::composite_mask;
use pocket_spec as spec;

use crate::geom::{logical_rect, physical_rect, wh, xy, Clip, Point, Rect};

/// Set the first `window.w * window.h` bytes of a plane (stride `stride`)
/// to `value`.
#[inline]
pub fn fill_mask_window(mask: &mut [u8], stride: u32, window: Rect, value: u8) {
    for y in 0..window.h {
        let start = y as usize * stride as usize;
        mask[start..start + window.w as usize].fill(value);
    }
}

/// Composite one GLYPH_RUN's atlas coverage into the plane window.
///
/// `bounds` limits the composited pixels; `window` is the plane's physical
/// rectangle. `alpha` is the run color's alpha, folded into the coverage.
#[allow(clippy::too_many_arguments)]
pub fn composite_glyph_run(
    atlas: &FontView<'_>,
    op: &[u32],
    bounds: Rect,
    scale: u32,
    alpha: u32,
    mask: &mut [u8],
    stride: u32,
    window: Rect,
) {
    let scale = scale as i32;
    let cell_w = atlas.cell_w as i32;
    let cell_h = atlas.cell_h as i32;
    let density = atlas.raster_density as i32;
    let coverage_w = atlas.coverage_width() as i32;
    let coverage_h = atlas.coverage_height() as i32;
    let bpr = atlas.bytes_per_row();
    let origin_x = window.x as i32;
    let origin_y = window.y as i32;
    for glyph in op[3..].as_chunks::<2>().0 {
        let (gx, gy) = xy(glyph[0]);
        let gid = (glyph[1] & 0xffff) as u16;
        if gid >= atlas.glyph_count {
            continue;
        }
        let rows = atlas.glyph_rows(gid);
        let x0 = (gx * scale).max(bounds.x as i32);
        let y0 = (gy * scale).max(bounds.y as i32);
        let x1 = ((gx + cell_w) * scale).min((bounds.x + bounds.w) as i32);
        let y1 = ((gy + cell_h) * scale).min((bounds.y + bounds.h) as i32);
        for py in y0..y1 {
            let sy = coverage_index(py - gy * scale, scale, density, coverage_h);
            let row = &rows[sy * bpr..];
            let mask_row = (py - origin_y) as usize * stride as usize;
            for px in x0..x1 {
                let sx = coverage_index(px - gx * scale, scale, density, coverage_w);
                composite_mask(
                    &mut mask[mask_row + (px - origin_x) as usize],
                    ((row[sx] as u32 * alpha + 127) / 255) as u8,
                );
            }
        }
    }
}

#[inline]
fn texel_alpha(view: &TexView<'_>, x: i32, y: i32) -> u32 {
    let x = x.clamp(0, view.w as i32 - 1) as usize;
    let y = y.clamp(0, view.h as i32 - 1) as usize;
    let index = y * view.w as usize + x;
    match view.format {
        spec::tex_format::RGBA8 => view.pixels[index * 4 + 3] as u32,
        spec::tex_format::ABGR4444 => {
            let o = index * 2;
            ((u16::from_le_bytes([view.pixels[o], view.pixels[o + 1]]) >> 12) as u32) * 17
        }
        spec::tex_format::INDEXED8 => view.palette.map_or(0, |palette| {
            palette[view.pixels[index] as usize * 4 + 3] as u32
        }),
        _ => 0,
    }
}

/// Alpha of a texture at normalized `(u, v)`, nearest or bilinear exactly as
/// the core samples it.
pub fn sample_alpha(view: &TexView<'_>, u: f32, v: f32) -> u8 {
    if !view.linear {
        return texel_alpha(view, (u * view.w as f32) as i32, (v * view.h as f32) as i32) as u8;
    }
    let Some(sample) = linear_sample_coordinates(view.w, view.h, u, v) else {
        return 0;
    };
    let lerp = |a: u32, b: u32, f: u32| (a * (256 - f) + b * f) >> 8;
    let top = lerp(
        texel_alpha(view, sample.x0 as i32, sample.y0 as i32),
        texel_alpha(view, sample.x1 as i32, sample.y0 as i32),
        sample.fx,
    );
    let bottom = lerp(
        texel_alpha(view, sample.x0 as i32, sample.y1 as i32),
        texel_alpha(view, sample.x1 as i32, sample.y1 as i32),
        sample.fx,
    );
    lerp(top, bottom, sample.fy) as u8
}

/// Composite one TEX_QUAD's alpha channel (times `global_alpha`) into the
/// plane window, restricted to the logical `clip`.
#[allow(clippy::too_many_arguments)]
pub fn alpha_quad_into_mask(
    view: &TexView<'_>,
    op: &[u32],
    clip: Clip,
    scale: u32,
    mask: &mut [u8],
    stride: u32,
    global_alpha: u8,
    window: Rect,
) {
    let logical = logical_rect(op[2], op[3]).intersect(clip);
    if logical.is_empty() {
        return;
    }
    let (x, y) = xy(op[2]);
    let (w, h) = wh(op[3]);
    let scale_i = scale as i32;
    let physical = physical_rect(logical, scale);
    let origin_x = window.x as i32;
    let origin_y = window.y as i32;
    let u0 = f32::from_bits(op[4]);
    let v0 = f32::from_bits(op[5]);
    let u1 = f32::from_bits(op[6]);
    let v1 = f32::from_bits(op[7]);
    for py in physical.y..physical.y + physical.h {
        let v = v0 + (v1 - v0) * ((py as i32 - y * scale_i) as f32 + 0.5) / (h * scale_i) as f32;
        let mask_row = (py as i32 - origin_y) as usize * stride as usize;
        for px in physical.x..physical.x + physical.w {
            let u =
                u0 + (u1 - u0) * ((px as i32 - x * scale_i) as f32 + 0.5) / (w * scale_i) as f32;
            let alpha = (sample_alpha(view, u, v) as u32 * global_alpha as u32 + 127) / 255;
            composite_mask(
                &mut mask[mask_row + (px as i32 - origin_x) as usize],
                alpha as u8,
            );
        }
    }
}

/// Newton's square root: this crate has no float library.
fn sqrt(value: f32) -> f32 {
    let mut root = f32::from_bits((value.to_bits() >> 1) + 0x1fc0_0000);
    for _ in 0..3 {
        root = 0.5 * (root + value / root);
    }
    root
}

/// The smallest integer at or above `value`, 0 below zero.
fn ceil(value: f32) -> usize {
    let whole = value as usize;
    whole + usize::from((whole as f32) < value)
}

/// The half-planes of a convex quad, each as the distance inside its edge in
/// physical pixels at a pixel centre.
pub struct QuadEdges([[f32; 3]; 4]);

impl QuadEdges {
    pub fn new(quad: [Point; 4]) -> Self {
        let mut edges = [[0.0; 3]; 4];
        let area: i64 = (0..4)
            .map(|i| {
                let (a, b) = (quad[i], quad[(i + 1) & 3]);
                a.x as i64 * b.y as i64 - b.x as i64 * a.y as i64
            })
            .sum();
        let sign = if area < 0 { -1.0 } else { 1.0 };
        for (i, edge) in edges.iter_mut().enumerate() {
            let (a, b) = (quad[i], quad[(i + 1) & 3]);
            let (nx, ny) = ((a.y - b.y) as f32 * sign, (b.x - a.x) as f32 * sign);
            let length = sqrt(nx * nx + ny * ny).max(1.0);
            let (nx, ny) = (nx / length, ny / length);
            // The distance of centre (x + 0.5, y + 0.5) from the line.
            *edge = [nx, ny, (0.5 - a.x as f32) * nx + (0.5 - a.y as f32) * ny];
        }
        Self(edges)
    }

    /// Write the coverage of the plane window times `alpha`. An edge pixel's
    /// coverage is its distance inside the edge, so the quad is antialiased.
    pub fn fill(&self, mask: &mut [u8], stride: u32, window: Rect, alpha: u8) {
        for y in 0..window.h {
            let py = (window.y + y) as f32;
            let start = y as usize * stride as usize;
            let row = &mut mask[start..start + window.w as usize];
            // Pixels [lo, hi) touch every edge's half-plane; [full0, full1)
            // lie half a pixel inside all of them.
            let (mut lo, mut hi) = (0.0f32, window.w as f32);
            let (mut full0, mut full1) = (0.0f32, window.w as f32);
            let mut outside = false;
            for [nx, ny, c] in self.0 {
                let at = nx * window.x as f32 + ny * py + c;
                if nx.abs() < 1e-6 {
                    outside |= at <= -0.5;
                    if at < 0.5 {
                        full1 = 0.0;
                    }
                } else if nx > 0.0 {
                    lo = lo.max((-0.5 - at) / nx);
                    full0 = full0.max((0.5 - at) / nx);
                } else {
                    hi = hi.min((-0.5 - at) / nx);
                    full1 = full1.min((0.5 - at) / nx);
                }
            }
            row.fill(0);
            if outside || lo >= hi {
                continue;
            }
            let first = lo.max(0.0) as usize;
            let last = ceil(hi).min(window.w as usize);
            let solid_start = ceil(full0);
            let solid_end = if full1 < 0.0 { 0 } else { full1 as usize + 1 }.min(last);
            let solid = solid_start..solid_end.max(solid_start);
            for x in (first..last).filter(|x| !solid.contains(x)) {
                let px = (window.x as usize + x) as f32;
                let inside = self
                    .0
                    .iter()
                    .map(|[nx, ny, c]| nx * px + ny * py + c)
                    .fold(f32::INFINITY, f32::min);
                let coverage = (inside + 0.5).clamp(0.0, 1.0);
                row[x] = (coverage * alpha as f32 + 0.5) as u8;
            }
            if !solid.is_empty() {
                row[solid].fill(alpha);
            }
        }
    }
}
