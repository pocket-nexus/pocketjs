//! CPU construction of stride-aligned A8 coverage planes for GE2D BlendA8.

use pocket_drivers::{FontView, TexView};
use pocket_raster::{coverage_index, linear_sample_coordinates};
use pocket_render::glyph_pages::composite_mask;
use pocket_spec as spec;

use crate::geom::{logical_rect, physical_rect, wh, xy, Clip, Point, Rect};

/// Fill `window.w` columns of each row with `value` and zero any stride
/// alignment padding `[window.w..stride]`.
#[inline]
pub fn fill_mask_window(mask: &mut [u8], stride: u32, window: Rect, value: u8) {
    let w = window.w as usize;
    let s = stride as usize;
    for y in 0..window.h as usize {
        let start = y * s;
        mask[start..start + w].fill(value);
        if s > w {
            mask[start + w..start + s].fill(0);
        }
    }
}

#[inline]
fn mul_div_255(a: u32, b: u32) -> u8 {
    let t = a * b + 128;
    ((t + (t >> 8)) >> 8) as u8
}

/// Composite one GLYPH_RUN's atlas coverage into the plane window.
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
    let scale_i = scale as i32;
    let cell_w = atlas.cell_w as i32;
    let cell_h = atlas.cell_h as i32;
    let density = atlas.raster_density as i32;
    let coverage_w = atlas.coverage_width() as i32;
    let coverage_h = atlas.coverage_height() as i32;
    let bpr = atlas.bytes_per_row();
    let origin_x = window.x as i32;
    let origin_y = window.y as i32;
    let bx0 = bounds.x as i32;
    let by0 = bounds.y as i32;
    let bx1 = (bounds.x + bounds.w) as i32;
    let by1 = (bounds.y + bounds.h) as i32;
    let stride_u = stride as usize;
    let direct_1to1 =
        scale_i == density && coverage_w == cell_w * density && coverage_h == cell_h * density;

    for glyph in op[3..].as_chunks::<2>().0 {
        let (gx, gy) = xy(glyph[0]);
        let gid = (glyph[1] & 0xffff) as u16;
        if gid >= atlas.glyph_count {
            continue;
        }
        let rows = atlas.glyph_rows(gid);
        let gx_phys = gx * scale_i;
        let gy_phys = gy * scale_i;
        let x0 = gx_phys.max(bx0);
        let y0 = gy_phys.max(by0);
        let x1 = (gx_phys + cell_w * scale_i).min(bx1);
        let y1 = (gy_phys + cell_h * scale_i).min(by1);
        if x0 >= x1 || y0 >= y1 {
            continue;
        }
        if direct_1to1 {
            let sx0 = (x0 - gx_phys) as usize;
            let dx0 = (x0 - origin_x) as usize;
            let count = (x1 - x0) as usize;
            if alpha == 255 {
                for py in y0..y1 {
                    let sy = (py - gy_phys) as usize;
                    let src = &rows[sy * bpr + sx0..sy * bpr + sx0 + count];
                    let dst_off = (py - origin_y) as usize * stride_u + dx0;
                    let dst = &mut mask[dst_off..dst_off + count];
                    for (d, &cov) in dst.iter_mut().zip(src.iter()) {
                        if cov == 0 {
                            continue;
                        }
                        if *d == 0 || cov == 255 {
                            *d = cov;
                        } else {
                            composite_mask(d, cov);
                        }
                    }
                }
            } else {
                for py in y0..y1 {
                    let sy = (py - gy_phys) as usize;
                    let src = &rows[sy * bpr + sx0..sy * bpr + sx0 + count];
                    let dst_off = (py - origin_y) as usize * stride_u + dx0;
                    let dst = &mut mask[dst_off..dst_off + count];
                    for (d, &cov) in dst.iter_mut().zip(src.iter()) {
                        if cov == 0 {
                            continue;
                        }
                        let eff = mul_div_255(cov as u32, alpha);
                        if eff == 0 {
                            continue;
                        }
                        if *d == 0 {
                            *d = eff;
                        } else {
                            composite_mask(d, eff);
                        }
                    }
                }
            }
        } else {
            for py in y0..y1 {
                let sy = coverage_index(py - gy_phys, scale_i, density, coverage_h);
                let row = &rows[sy * bpr..];
                let mask_row = (py - origin_y) as usize * stride_u;
                for px in x0..x1 {
                    let sx = coverage_index(px - gx_phys, scale_i, density, coverage_w);
                    let raw = row[sx];
                    if raw == 0 {
                        continue;
                    }
                    let eff = if alpha == 255 {
                        raw
                    } else {
                        mul_div_255(raw as u32, alpha)
                    };
                    let d = &mut mask[mask_row + (px - origin_x) as usize];
                    if *d == 0 || eff == 255 {
                        *d = eff;
                    } else {
                        composite_mask(d, eff);
                    }
                }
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

fn sqrt(value: f32) -> f32 {
    let mut root = f32::from_bits((value.to_bits() >> 1) + 0x1fc0_0000);
    for _ in 0..3 {
        root = 0.5 * (root + value / root);
    }
    root
}

fn ceil(value: f32) -> usize {
    let whole = value as usize;
    whole + usize::from((whole as f32) < value)
}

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
            *edge = [nx, ny, (0.5 - a.x as f32) * nx + (0.5 - a.y as f32) * ny];
        }
        Self(edges)
    }

    pub fn fill(&self, mask: &mut [u8], stride: u32, window: Rect, alpha: u8) {
        let w = window.w as usize;
        let s = stride as usize;
        for y in 0..window.h {
            let py = (window.y + y) as f32;
            let start = y as usize * s;
            if s > w {
                mask[start + w..start + s].fill(0);
            }
            let row = &mut mask[start..start + w];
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
            let last = ceil(hi).min(w);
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
