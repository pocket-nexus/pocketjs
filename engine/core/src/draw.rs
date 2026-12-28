//! Tree walk -> DrawList + the CPU CLIP STAGE `[R]`.
//!
//! Word/byte layout is pinned in contracts/spec/spec.ts ("DRAWLIST op format"); op
//! codes in spec::draw_op. GUARANTEE upheld here: every coordinate emitted is
//! inside [0, viewport w] x [0, viewport h] — never negative, never off-screen —
//! because the PSP GE wraps i16 coordinates. Clipping re-interpolates UVs
//! (TEX_QUAD) and gradient endpoint colors (GRAD_RECT). A list with
//! `stable_motion_paint` set instead emits partially clipped gradients
//! unclipped inside a SCISSOR; those coordinates may leave the viewport.
//!
//! Transforms (translate/rotate/skewX/scale) compose down the walk as 2D affines.
//! Axis-aligned content uses RECT/GRAD_RECT/TEX_QUAD; ROTATED solid/gradient
//! boxes are corner-transformed, Sutherland-Hodgman-clipped and emitted as
//! TRI ops. v1 degradations (documented):
//!   - rotated, skewed or mirrored IMAGE quads and glyph cells become clipped
//!     TEX_TRI fans; glyph cells sample the shared coverage pages tinted with
//!     the text color. Axis-aligned scales use clipped, tinted page TEX_QUADs.
//!     Transformed glyph cells outside the clip rect are dropped; the rest
//!     are clipped to the viewport and the overflow SCISSOR clips their
//!     pixels. Identity-scale GLYPH_RUN cells whose top-left leaves the
//!     screen range or whose cell leaves the clip rect are dropped;
//!   - rounded corners and shadows are emitted for axis-aligned boxes as
//!     deterministic alpha-covered RECT spans; rotated rounded boxes use a
//!     screen-space RECT-span approximation (corners stay visible);
//!   - opacity multiplies vertex alpha down the subtree (wrong on overlap,
//!     per docs/DESIGN.md punt list).

use alloc::{collections::BTreeMap, vec::Vec};

use crate::fmath::{clampf, cosf, sinf, sqrtf, tanf};
use crate::ink;
use crate::layout::{floorf, roundf};
use crate::spec;
use crate::style::{self, StyleTable, NO_GRADIENT};
use crate::text::Fonts;
use crate::tree::{Shown, Tree};

pub use pocket_drivers::{DrawList, TextBox};

// ---- small math (no_std: no libm, no micromath — local polyfills) -----------

const PI: f32 = core::f32::consts::PI;

/// Row-major 2D affine: p' = (a*x + c*y + tx, b*x + d*y + ty).
#[derive(Clone, Copy, Debug)]
pub struct Affine {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub tx: f32,
    pub ty: f32,
}

impl Affine {
    pub const IDENTITY: Affine = Affine {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    #[inline]
    pub(crate) fn translate(tx: f32, ty: f32) -> Affine {
        Affine {
            tx,
            ty,
            ..Affine::IDENTITY
        }
    }

    /// self ∘ other (apply `other` first, then `self`).
    fn then(&self, o: &Affine) -> Affine {
        Affine {
            a: self.a * o.a + self.c * o.b,
            b: self.b * o.a + self.d * o.b,
            c: self.a * o.c + self.c * o.d,
            d: self.b * o.c + self.d * o.d,
            tx: self.a * o.tx + self.c * o.ty + self.tx,
            ty: self.b * o.tx + self.d * o.ty + self.ty,
        }
    }

    #[inline]
    fn apply(&self, x: f32, y: f32) -> (f32, f32) {
        (
            self.a * x + self.c * y + self.tx,
            self.b * x + self.d * y + self.ty,
        )
    }

    /// True when the transform maps axis-aligned rects to axis-aligned,
    /// non-mirrored rects.
    #[inline]
    fn is_axis_aligned(&self) -> bool {
        self.b == 0.0 && self.c == 0.0 && self.a > 0.0 && self.d > 0.0
    }
}

// ---- 3D transforms (perspective subtrees) ---------------------------------------
//
// A node with `perspective > 0` becomes a 3D CONTEXT ROOT: its subtree
// composes 3x4 affine matrices (implicit preserve-3d), every painted box is
// projected through the root's perspective distance about the root center,
// and the projected quads are painter-sorted by camera-space depth before
// being clipped and emitted as TRIs. Glyph runs project their anchor and draw
// upright/unscaled; images and box decoration (radius/border/shadow) are not
// part of the 3D contract.

/// Row-major 3x4 affine 3D matrix (the w row is implicitly [0,0,0,1] — all
/// composed ops are affine; perspective happens at projection time).
#[derive(Clone, Copy)]
struct Mat34 {
    m: [f32; 12],
}

impl Mat34 {
    const IDENTITY: Mat34 = Mat34 {
        m: [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
    };

    /// self ∘ other (apply `other` first, then `self`).
    fn then(&self, o: &Mat34) -> Mat34 {
        let a = &self.m;
        let b = &o.m;
        let mut out = [0.0f32; 12];
        for row in 0..3 {
            for col in 0..4 {
                let mut v =
                    a[row * 4] * b[col] + a[row * 4 + 1] * b[4 + col] + a[row * 4 + 2] * b[8 + col];
                if col == 3 {
                    v += a[row * 4 + 3];
                }
                out[row * 4 + col] = v;
            }
        }
        Mat34 { m: out }
    }

    #[inline]
    fn apply(&self, x: f32, y: f32, z: f32) -> (f32, f32, f32) {
        let m = &self.m;
        (
            m[0] * x + m[1] * y + m[2] * z + m[3],
            m[4] * x + m[5] * y + m[6] * z + m[7],
            m[8] * x + m[9] * y + m[10] * z + m[11],
        )
    }

    fn translate(x: f32, y: f32, z: f32) -> Mat34 {
        Mat34 {
            m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z],
        }
    }

    fn rot_x(deg: f32) -> Mat34 {
        let r = deg * (PI / 180.0);
        let (s, c) = (sinf(r), cosf(r));
        // Screen y grows DOWN: positive rotateX tips the top edge away, like CSS.
        Mat34 {
            m: [1.0, 0.0, 0.0, 0.0, 0.0, c, s, 0.0, 0.0, -s, c, 0.0],
        }
    }

    fn rot_y(deg: f32) -> Mat34 {
        let r = deg * (PI / 180.0);
        let (s, c) = (sinf(r), cosf(r));
        Mat34 {
            m: [c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0],
        }
    }

    fn rot_z(deg: f32) -> Mat34 {
        let r = deg * (PI / 180.0);
        let (s, c) = (sinf(r), cosf(r));
        Mat34 {
            m: [c, -s, 0.0, 0.0, s, c, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        }
    }

    fn scale(sx: f32, sy: f32) -> Mat34 {
        Mat34 {
            m: [sx, 0.0, 0.0, 0.0, 0.0, sy, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        }
    }

    fn skew_x(deg: f32) -> Mat34 {
        let r = deg * (PI / 180.0);
        let t = tanf(r);
        Mat34 {
            m: [1.0, t, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        }
    }
}

/// One projected subdivision cell inside a textured 3D image. Cells stay in
/// one shared scratch vector instead of allocating a separate Vec per image.
struct TexCell {
    depth: f32,
    pts: [(f32, f32); 4],
    uv: [(f32, f32); 4],
}

/// One depth-sorted paintable inside a 3D context.
enum Item3 {
    /// Projected flat-color quad (screen space, pre-clip).
    Quad { pts: [(f32, f32); 4], color: u32 },
    /// One image node's projected cells. The mesh is the painter-sort unit so
    /// all TEX_TRIs for its texture remain consecutive for host batching.
    TexMesh {
        cell_start: usize,
        cell_end: usize,
        tex: u32,
        modulate: u32,
    },
    /// A text node's glyph run, anchored at its projected origin.
    Run {
        slot: u32,
        origin: (f32, f32),
        opacity: f32,
    },
}

/// Screen-space clip rect (x0 <= x1, y0 <= y1), f32 but integer-valued.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Clip {
    pub(crate) x0: f32,
    pub(crate) y0: f32,
    pub(crate) x1: f32,
    pub(crate) y1: f32,
}

/// The walk reaches this many px past the clip: a text there draws nothing
/// yet, and asks a host's larger font pack for its rare characters before
/// it scrolls into view.
const REACH: f32 = 96.0;

impl Clip {
    /// The full-viewport clip (the PSP screen, or whatever `Ui::set_viewport`
    /// established).
    fn viewport(screen: (f32, f32)) -> Clip {
        Clip {
            x0: 0.0,
            y0: 0.0,
            x1: screen.0,
            y1: screen.1,
        }
    }

    fn intersect(&self, o: &Clip) -> Clip {
        Clip {
            x0: self.x0.max(o.x0),
            y0: self.y0.max(o.y0),
            x1: self.x1.min(o.x1),
            y1: self.y1.min(o.y1),
        }
    }

    #[inline]
    fn is_empty(&self) -> bool {
        self.x1 <= self.x0 || self.y1 <= self.y0
    }

    /// Half-open containment ([x0, x1) x [y0, y1)) — matches the pixel span
    /// a painted rect covers, so the viewport edge is outside.
    #[inline]
    fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x0 && x < self.x1 && y >= self.y0 && y < self.y1
    }
}

// ---- word packing -------------------------------------------------------------

#[inline]
fn xy_word(x: f32, y: f32) -> u32 {
    let xi = roundf(x) as i32 as i16 as u16 as u32;
    let yi = roundf(y) as i32 as i16 as u16 as u32;
    xi | (yi << 16)
}

/// Whether the clip cut the box `(x0, y0)-(x1, y1)` down to `visible`, and the
/// whole box still fits the DrawList's i16 positions and u16 sizes.
fn clipped_inside_i16(x0: f32, y0: f32, x1: f32, y1: f32, visible: &Clip) -> bool {
    let cut = roundf(visible.x0) != roundf(x0)
        || roundf(visible.y0) != roundf(y0)
        || roundf(visible.x1) != roundf(x1)
        || roundf(visible.y1) != roundf(y1);
    let fits = |v: f32| (-32768.0..=32767.0).contains(&roundf(v));
    cut && fits(x0) && fits(y0) && fits(x1) && fits(y1)
}

#[inline]
fn wh_word(w: f32, h: f32) -> u32 {
    let wi = roundf(w) as i32 as u16 as u32;
    let hi = roundf(h) as i32 as u16 as u32;
    wi | (hi << 16)
}

/// Multiply a packed ABGR color's alpha by `opacity` (0..1).
fn scale_alpha(color: u32, opacity: f32) -> u32 {
    if opacity >= 1.0 {
        return color;
    }
    let a = ((color >> 24) & 0xff) as f32 * clampf(opacity, 0.0, 1.0);
    (color & 0x00ff_ffff) | ((((a + 0.5) as u32) & 0xff) << 24)
}

#[inline]
fn alpha(color: u32) -> u32 {
    color >> 24
}

#[inline]
fn with_alpha_abgr(color: u32, a: u32) -> u32 {
    (color & 0x00ff_ffff) | ((a & 0xff) << 24)
}

#[inline]
fn scale_alpha_coverage(color: u32, coverage: u32) -> u32 {
    let a = ((alpha(color) * coverage.min(255) + 127) / 255).min(255);
    with_alpha_abgr(color, a)
}

#[inline]
fn ceilf(x: f32) -> f32 {
    -floorf(-x)
}

// ---- fills ---------------------------------------------------------------------

#[derive(Clone, Copy)]
enum Fill {
    Flat(u32),
    /// Colors already opacity-scaled; dir = spec::GradDir ordinal. The
    /// optional middle stop is `(color, position)` along from -> to.
    Grad {
        from: u32,
        via: Option<(u32, f32)>,
        to: u32,
        dir: u32,
    },
}

fn gradient_color(from: u32, via: Option<(u32, f32)>, to: u32, f: f32) -> u32 {
    let f = clampf(f, 0.0, 1.0);
    if let Some((middle, position)) = via {
        let position = clampf(position, 0.0, 1.0);
        if position > 0.0 && position < 1.0 {
            return if f <= position {
                lerp_color(from, middle, f / position)
            } else {
                lerp_color(middle, to, (f - position) / (1.0 - position))
            };
        }
    }
    lerp_color(from, to, f)
}

/// Color of a local-rect corner under a fill. Corner order: 0 TL, 1 TR,
/// 2 BR, 3 BL.
fn corner_color(fill: &Fill, corner: usize) -> u32 {
    match *fill {
        Fill::Flat(c) => c,
        Fill::Grad { from, to, dir, .. } => {
            let at_from = match dir {
                d if d == spec::GradDir::ToTop as u32 => corner == 2 || corner == 3, // from at bottom
                d if d == spec::GradDir::ToLeft as u32 => corner == 1 || corner == 2, // from at right
                d if d == spec::GradDir::ToRight as u32 => corner == 0 || corner == 3, // from at left
                _ => corner == 0 || corner == 1, // ToBottom: from at top
            };
            if at_from {
                from
            } else {
                to
            }
        }
    }
}

fn lerp_color(a: u32, b: u32, f: f32) -> u32 {
    crate::anim::interp(a, b, f, true)
}

#[inline]
fn coverage_from_unit(x: f32) -> u32 {
    let v = clampf(x, 0.0, 1.0);
    (v * 255.0 + 0.5) as u32
}

#[inline]
fn coverage_mul(a: u32, b: u32) -> u32 {
    ((a.min(255) * b.min(255) + 127) / 255).min(255)
}

fn pixel_interval_coverage(pixel: i32, start: f32, end: f32) -> u32 {
    let a = (pixel as f32).max(start);
    let b = ((pixel + 1) as f32).min(end);
    if b <= a {
        0
    } else {
        coverage_from_unit(b - a)
    }
}

fn gradient_run_limit(fill: &Fill) -> i32 {
    match *fill {
        Fill::Grad { dir, .. }
            if dir == spec::GradDir::ToLeft as u32 || dir == spec::GradDir::ToRight as u32 =>
        {
            4
        }
        _ => 1_000_000,
    }
}

fn vertical_gradient(fill: &Fill) -> bool {
    match *fill {
        Fill::Grad { dir, .. } => {
            dir == spec::GradDir::ToTop as u32 || dir == spec::GradDir::ToBottom as u32
        }
        _ => false,
    }
}

fn fill_color_at(
    fill: &Fill,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    sx0: i32,
    sy: i32,
    sx1: i32,
    coverage: u32,
) -> u32 {
    let color = match *fill {
        Fill::Flat(color) => color,
        Fill::Grad { from, via, to, dir } => {
            let horizontal =
                dir == spec::GradDir::ToLeft as u32 || dir == spec::GradDir::ToRight as u32;
            let (p, denom) = if horizontal {
                (((sx0 + sx1) as f32 * 0.5) - x0, x1 - x0)
            } else {
                (sy as f32 + 0.5 - y0, y1 - y0)
            };
            let f = if denom <= 0.0 {
                0.0
            } else {
                clampf(p / denom, 0.0, 1.0)
            };
            let directed =
                if dir == spec::GradDir::ToTop as u32 || dir == spec::GradDir::ToLeft as u32 {
                    1.0 - f
                } else {
                    f
                };
            gradient_color(from, via, to, directed)
        }
    };
    scale_alpha_coverage(color, coverage)
}

// ---- the walker ------------------------------------------------------------------

/// Core-owned textures shared across draws. Antialiased discs turn rounded
/// corners into O(1) TEX_QUADs instead of per-row coverage spans. Glyph pages
/// keep scaled text on the portable texture path without a new DrawList op.
pub struct PaintCache {
    /// (logical radius px, generation-tagged texture handle). Handles re-validate
    /// through `tex_resolve` on every use: `free_texture` is allowed to free
    /// a disc slot (JS misuse), which simply goes stale here and re-bakes.
    entries: Vec<(u32, i32)>,
    /// Radii above `DISC_MAX_R` without a disc: (logical radius px, frame of
    /// the last draw that asked for it, draws in a row that asked). At most
    /// `DISC_COUNTED`; one that the last two draws did not ask for is
    /// replaced.
    recurring: Vec<(u32, u64, u32)>,
    /// Frames of the last two draws.
    drawn: [u64; 2],
    glyphs: Vec<GlyphPage>,
    borders: Vec<([u32; 4], i32)>,
    layouts: BTreeMap<u32, CachedTextLayout>,
    /// Soft-wrapped runs (PROP textWrap) by node slot: the source run, its
    /// typographic key and the run with breaks inserted (`None`: it fits).
    wraps: BTreeMap<u32, CachedWrap>,
    subtrees: crate::draw_cache::DrawCache,
}

struct CachedWrap {
    key: [u64; 5],
    source: alloc::string::String,
    rows: Option<alloc::string::String>,
}

// Node-indexed placement cache. Transforms and tint do not affect placement;
// text, font revision, width and all typographic inputs do. Bounds prevent
// retained or churned trees from growing this cache without limit.
struct CachedTextLayout {
    key: [u64; 7],
    text: alloc::string::String,
    glyphs: Vec<crate::text::GlyphPos>,
    /// The system face of the glyphs the run's own atlas lacks.
    system: Option<u8>,
    bounds: [f32; 4],
    used: u64,
}

struct GlyphPage {
    slot: u8,
    revision: u64,
    page: u32,
    handle: i32,
}

impl PaintCache {
    pub const fn new() -> PaintCache {
        PaintCache {
            entries: Vec::new(),
            recurring: Vec::new(),
            drawn: [0; 2],
            glyphs: Vec::new(),
            borders: Vec::new(),
            layouts: BTreeMap::new(),
            wraps: BTreeMap::new(),
            subtrees: crate::draw_cache::DrawCache::new(),
        }
    }

    pub(crate) fn invalidate_draw_cache(&mut self) {
        self.subtrees.invalidate();
    }

    #[cfg(test)]
    pub(crate) fn set_draw_cache_bypass(&mut self, bypass: bool) {
        self.subtrees.bypass = bypass;
    }

    #[cfg(test)]
    pub(crate) fn draw_cache_info(&self) -> (bool, usize, u32, usize) {
        self.subtrees.info()
    }

    /// Resident bytes and evictable `(age, slot_index, is_mask)` candidates for
    /// cached procedural masks (`disc_texture` and `border_texture`) not drawn
    /// in `last_draw` and not pinned by an in-flight fence.
    pub(crate) fn collect_evictable_masks(
        &mut self,
        textures: &[crate::TexSlot],
        last_draw: u32,
        now: u32,
        resident: &mut usize,
        candidates: &mut Vec<(u32, usize, bool)>,
    ) {
        self.entries
            .retain(|&(_, handle)| crate::tex_resolve(textures, handle).is_some());
        self.borders
            .retain(|&(_, handle)| crate::tex_resolve(textures, handle).is_some());
        for handle in self
            .entries
            .iter()
            .map(|&(_, h)| h)
            .chain(self.borders.iter().map(|&(_, h)| h))
        {
            let Some(slot_idx) = crate::tex_resolve(textures, handle) else {
                continue;
            };
            let slot = &textures[slot_idx as usize];
            let Some(tex) = slot.tex.as_ref() else {
                continue;
            };
            if !tex.is_resident() {
                continue;
            }
            *resident += tex.byte_len;
            let used = tex.used.get();
            if slot.fence == 0 && used != last_draw {
                candidates.push((now.wrapping_sub(used), slot_idx as usize, true));
            }
        }
    }

    pub(crate) fn prune_dead_masks(&mut self, textures: &[crate::TexSlot]) {
        self.entries
            .retain(|&(_, handle)| crate::tex_resolve(textures, handle).is_some());
        self.borders
            .retain(|&(_, handle)| crate::tex_resolve(textures, handle).is_some());
    }

    #[cfg(test)]
    pub(crate) fn clear_text_layouts(&mut self) {
        self.layouts.clear();
        self.subtrees.invalidate();
    }

    #[cfg(test)]
    pub(crate) fn text_layout_usage(&self) -> (usize, usize, usize) {
        (
            self.layouts.len(),
            self.layouts.values().map(|e| e.glyphs.capacity()).sum(),
            self.layouts.values().map(|e| e.text.capacity()).sum(),
        )
    }
}

// Sampling descriptors remain available at the existing public path.
pub use pocket_render::glyph_pages::GlyphSampler;

/// Compatibility constructor for core-owned Atlas values.
pub(crate) struct GlyphPageLayout;
impl GlyphPageLayout {
    pub fn new(
        atlas: &crate::text::Atlas,
        gid: u16,
    ) -> Option<pocket_render::glyph_pages::GlyphPageLayout> {
        pocket_render::glyph_pages::GlyphPageLayout::new(crate::font_pages::view(atlas), gid)
    }
}

/// Coverage pages for transformed text use the existing portable TEX_QUAD
/// contract. T8 keeps one byte per sample; the palette supplies white RGB and
/// coverage alpha, so text color remains a per-quad tint. Pages are shared by
/// all runs at every scale, with one transparent texel around each cell to
/// prevent bilinear sampling from bleeding a neighboring glyph.
pub(crate) fn glyph_page(
    cache: &mut PaintCache,
    textures: &mut Vec<crate::TexSlot>,
    free: &mut Vec<u32>,
    atlas: &crate::text::Atlas,
    revision: u64,
    gid: u16,
) -> Option<GlyphSampler> {
    let layout = GlyphPageLayout::new(atlas, gid)?;
    let page = layout.page();
    let width = layout.width();
    let height = layout.height();
    // A load/stream update invalidates every page of that font. Release the
    // old generation before allocating its replacement; stale handles cannot
    // alias a new texture even if the free-list reuses the same slot.
    cache.glyphs.retain(|entry| {
        if entry.slot != atlas.slot || entry.revision == revision {
            return true;
        }
        if let Some(index) = crate::tex_resolve(textures, entry.handle) {
            let slot = &mut textures[index as usize];
            slot.vacate();
            slot.gen = ((slot.gen as u32 + 1) & crate::TEX_GEN_MASK) as u16;
            free.push(index);
        }
        false
    });
    let cached = cache
        .glyphs
        .iter()
        .position(|e| e.slot == atlas.slot && e.page == page);
    let entry = if let Some(i) =
        cached.filter(|&i| crate::tex_resolve(textures, cache.glyphs[i].handle).is_some())
    {
        &cache.glyphs[i]
    } else {
        if let Some(i) = cached {
            cache.glyphs.swap_remove(i);
        }
        let byte_len = (width * height) as usize;
        let mut data = Vec::new();
        data.try_reserve_exact(byte_len.div_ceil(16)).ok()?;
        data.resize(byte_len.div_ceil(16), 0u128);
        let bytes =
            unsafe { core::slice::from_raw_parts_mut(data.as_mut_ptr() as *mut u8, byte_len) };
        if !layout.expand_a8(crate::font_pages::view(atlas), bytes) {
            return None;
        }
        let handle = crate::tex_alloc(
            textures,
            free,
            crate::Texture {
                data: core::cell::OnceCell::from(data),
                source: None,
                used: core::cell::Cell::new(0),
                byte_len,
                w: width,
                h: height,
                format: spec::tex_format::INDEXED8,
                palette: Some(crate::TexturePalette::Glyph),
                linear: true,
                revision: 0,
            },
        );
        if handle < 0 {
            return None;
        }
        cache.glyphs.push(GlyphPage {
            slot: atlas.slot,
            revision,
            page,
            handle,
        });
        cache.glyphs.last()?
    };
    Some(layout.sampler(entry.handle as u32))
}

impl Default for PaintCache {
    fn default() -> Self {
        Self::new()
    }
}

/// Corner radii up to this many logical pixels are baked into a disc at the
/// first draw that asks. UI corner radii recur and stay cached.
const DISC_MAX_R: u32 = 32;
/// A larger radius is baked while its disc is at most this many raster pixels
/// wide, which is the texture of a `DISC_MAX_R` corner at density 2 ...
const DISC_LARGE_DIAMETER: u32 = 128;
/// ... once this many draws in a row asked for it. An ANIMATED radius (a
/// scaling rounded-full splash) asks for a new radius every frame: baking
/// those spiked a real-PSP frame to 118 ms and grew the texture list without
/// bound, so a radius that changes keeps the analytic span path.
const DISC_STABLE_DRAWS: u32 = 8;
/// Discs of radii above `DISC_MAX_R` kept at a time. They are not released:
/// a further radius keeps the span path.
const DISC_LARGE_ENTRIES: usize = 8;
/// Radii above `DISC_MAX_R` whose draws are counted at a time.
const DISC_COUNTED: usize = 8;

impl PaintCache {
    /// The draw of `frame` begins. Roots drawn for one frame are one draw.
    fn begin_draw(&mut self, frame: u64) {
        if self.drawn[0] != frame {
            self.drawn = [frame, self.drawn[0]];
        }
    }

    /// Whether a flat rounded box of logical radius `r_px` draws its corners
    /// from a baked disc: a radius up to `DISC_MAX_R` at once, a larger one
    /// after `DISC_STABLE_DRAWS` draws in a row asked for it, while its disc
    /// fits `DISC_LARGE_DIAMETER` and `DISC_LARGE_ENTRIES` are not all taken.
    fn bakes_disc(&mut self, r_px: u32, raster_density: u32) -> bool {
        if r_px <= DISC_MAX_R {
            return true;
        }
        if r_px
            .checked_mul(2 * raster_density)
            .is_none_or(|diameter| diameter > DISC_LARGE_DIAMETER)
        {
            return false;
        }
        if self.entries.iter().any(|&(r, _)| r == r_px) {
            return true;
        }
        let [now, before] = self.drawn;
        let draws = match self.recurring.iter_mut().find(|entry| entry.0 == r_px) {
            Some(entry) => {
                if entry.1 != now {
                    entry.2 = if entry.1 == before { entry.2 + 1 } else { 1 };
                    entry.1 = now;
                }
                entry.2
            }
            None => {
                if self.recurring.len() == DISC_COUNTED {
                    // A radius that neither of the last two draws asked for
                    // gives its place; without one this radius waits.
                    let Some(stale) = self.recurring.iter().position(|entry| entry.1 < before)
                    else {
                        return false;
                    };
                    self.recurring.swap_remove(stale);
                }
                self.recurring.push((r_px, now, 1));
                1
            }
        };
        let large = self.entries.iter().filter(|&&(r, _)| r > DISC_MAX_R);
        if draws < DISC_STABLE_DRAWS || large.count() >= DISC_LARGE_ENTRIES {
            return false;
        }
        self.recurring.retain(|entry| entry.0 != r_px);
        true
    }
}

/// Get (or bake + upload) the AA disc texture for logical `r_px`. The disc is
/// a density-scaled 2r x 2r circle, supersampled 4x4, stored as 1-byte/texel
/// `INDEXED8` coverage indices backed by the static white-alpha CLUT and padded
/// to pow2 — corners sample their quadrant and modulate by the fill color,
/// matching the white-RGB `RGBA8` representation bit-for-bit at 1/4th the
/// resident memory and 1/8th the peak bake allocation.
fn disc_texture(
    cache: &mut PaintCache,
    textures: &mut Vec<crate::TexSlot>,
    tex_free: &mut Vec<u32>,
    r_px: u32,
    raster_density: u32,
) -> Option<(u32, u32)> {
    let raster_radius = r_px.checked_mul(raster_density)?;
    let size = 2u32.checked_mul(raster_radius)?;
    let dim = pow2_at_least(size);
    if dim > spec::TEX_MAX_DIM {
        return None;
    }
    if let Some(&(_, handle)) = cache.entries.iter().find(|&&(r, _)| r == r_px) {
        // Re-validate: a freed disc slot (free_texture on our handle) goes
        // stale here; drop the entry and re-bake below.
        if crate::tex_resolve(textures, handle).is_some() {
            return Some((handle as u32, dim));
        }
        cache.entries.retain(|&(r, _)| r != r_px);
    }
    let byte_len = (dim * dim) as usize;
    // A box whose disc does not fit the heap keeps the span path.
    let mut chunks = Vec::new();
    chunks.try_reserve_exact(byte_len.div_ceil(16)).ok()?;
    chunks.resize(byte_len.div_ceil(16), 0u128);
    let px = unsafe { core::slice::from_raw_parts_mut(chunks.as_mut_ptr() as *mut u8, byte_len) };
    // Exact integer 8x-scaled coordinates: fx - c = (8*x + 2*sx + 1 - 8*r) / 8,
    // which is bit-identical to the f32 dyadic supersample test and symmetric
    // across all 8 octants of the 2r x 2r square.
    let r8 = 8 * raster_radius as i32;
    let rr64 = (r8 as i64) * (r8 as i64);
    let dim_usize = dim as usize;
    let size_usize = size as usize;
    for y in 0..raster_radius as usize {
        let iy_base = 8 * y as i32 - r8;
        let my = size_usize - 1 - y;
        for x in 0..=y {
            let ix_base = 8 * x as i32 - r8;
            let mut covered = 0u32;
            // Outer clip: if the farthest corner from center is inside, all 16 subsamples hit;
            // if the nearest corner to center is outside, 0 subsamples hit.
            let near_x = (ix_base + 7) as i64;
            let near_y = (iy_base + 7) as i64;
            if near_x * near_x + near_y * near_y <= rr64 {
                let far_x = (ix_base + 1) as i64;
                let far_y = (iy_base + 1) as i64;
                if far_x * far_x + far_y * far_y <= rr64 {
                    covered = 16;
                } else {
                    for sy in 0..4i32 {
                        let dy = (iy_base + 2 * sy + 1) as i64;
                        let dy2 = dy * dy;
                        for sx in 0..4i32 {
                            let dx = (ix_base + 2 * sx + 1) as i64;
                            if dx * dx + dy2 <= rr64 {
                                covered += 1;
                            }
                        }
                    }
                }
            }
            if covered > 0 {
                let alpha = ((covered * 255 + 8) / 16) as u8;
                let mx = size_usize - 1 - x;
                px[y * dim_usize + x] = alpha;
                px[y * dim_usize + mx] = alpha;
                px[my * dim_usize + x] = alpha;
                px[my * dim_usize + mx] = alpha;
                px[x * dim_usize + y] = alpha;
                px[x * dim_usize + my] = alpha;
                px[mx * dim_usize + y] = alpha;
                px[mx * dim_usize + my] = alpha;
            }
        }
    }
    let handle = crate::tex_alloc(
        textures,
        tex_free,
        crate::Texture {
            data: core::cell::OnceCell::from(chunks),
            source: None,
            used: core::cell::Cell::new(0),
            byte_len,
            w: dim,
            h: dim,
            format: spec::tex_format::INDEXED8,
            palette: Some(crate::TexturePalette::Mask),
            // Linear: GL hosts sample the AA coverage smoothly under the
            // fixed-function interpolators' sub-texel drift (SGX-class ES1.1
            // parts turn NEAREST drift into staircased corners); at exact
            // 1:1 texel alignment — every density-1 software raster — linear
            // collapses to the nearest texel, so golden-pinned output is
            // byte-identical.
            linear: true,
            revision: 0,
        },
    );
    if handle < 0 {
        return None;
    }
    cache.entries.push((r_px, handle));
    Some((handle as u32, dim))
}

#[inline]
fn pow2_at_least(n: u32) -> u32 {
    let mut p = 1u32;
    while p < n {
        p <<= 1;
    }
    p
}

/// A node's local frame: layout position + translate, then rotate/scale
/// about its transform origin. Shared by paint and hit_test so pointer
/// geometry can never drift from painted geometry.
pub(crate) fn local_affine(l: &crate::tree::LayoutRect, r: &style::Resolved) -> Affine {
    let mut local = Affine::translate(l.x + r.translate_x, l.y + r.translate_y);
    if r.rotate != 0.0 || r.skew_x != 0.0 || r.scale != 1.0 || r.scale_x != 1.0 || r.scale_y != 1.0
    {
        // Transform origin: node center offset by the origin fractions
        // (`origin-*` utilities; e.g. origin-bottom = (0, +0.5)).
        let (cx, cy) = (l.w * (0.5 + r.origin_x), l.h * (0.5 + r.origin_y));
        let rad = r.rotate * (PI / 180.0);
        // rotate == 0 keeps EXACT axis alignment (the trig polyfill is a
        // few ulp off at multiples of pi/2, which would silently demote
        // scale-only transforms to the TRI path).
        let (s, c) = if r.rotate == 0.0 {
            (0.0, 1.0)
        } else {
            (sinf(rad), cosf(rad))
        };
        // skewX == 0 keeps the shear term exactly zero for the same reason.
        let t = if r.skew_x == 0.0 {
            0.0
        } else {
            tanf(r.skew_x * (PI / 180.0))
        };
        let sx = r.scale * r.scale_x;
        let sy = r.scale * r.scale_y;
        // translate(c) * rotate * skewX * scale * translate(-c)
        let (ma, mb) = (c * sx, s * sx);
        let (mc, md) = (c * t * sy - s * sy, s * t * sy + c * sy);
        let m = Affine {
            a: ma,
            b: mb,
            c: mc,
            d: md,
            tx: cx - (ma * cx + mc * cy),
            ty: cy - (mb * cx + md * cy),
        };
        local = local.then(&m);
    }
    local
}

/// AABB (intersected with the screen) of a local rect under `world` —
/// conservative integer bounds: floor mins, ceil maxes.
fn world_aabb_of(screen: (f32, f32), world: &Affine, w: f32, h: f32) -> Clip {
    let c = affine_aabb(world, [0.0, 0.0, w, h]);
    Clip {
        x0: floorf(clampf(c.x0, 0.0, screen.0)),
        y0: floorf(clampf(c.y0, 0.0, screen.1)),
        x1: ceilf(clampf(c.x1, 0.0, screen.0)),
        y1: ceilf(clampf(c.y1, 0.0, screen.1)),
    }
}

/// Unclamped screen AABB of the local rect [x0, y0, x1, y1] under `world`.
pub(crate) fn affine_aabb(world: &Affine, rect: [f32; 4]) -> Clip {
    let [x0, y0, x1, y1] = rect;
    let pts = [
        world.apply(x0, y0),
        world.apply(x1, y0),
        world.apply(x1, y1),
        world.apply(x0, y1),
    ];
    let mut c = Clip {
        x0: pts[0].0,
        y0: pts[0].1,
        x1: pts[0].0,
        y1: pts[0].1,
    };
    for &(x, y) in &pts[1..] {
        c.x0 = c.x0.min(x);
        c.y0 = c.y0.min(y);
        c.x1 = c.x1.max(x);
        c.y1 = c.y1.max(y);
    }
    c
}

/// A screen point mapped into a node's local space under an invertible
/// world transform; None for degenerate transforms (which hit nothing).
fn local_point(world: &Affine, px: f32, py: f32) -> Option<(f32, f32)> {
    let det = world.a * world.d - world.b * world.c;
    if det == 0.0 {
        return None;
    }
    let dx = px - world.tx;
    let dy = py - world.ty;
    Some((
        (world.d * dx - world.c * dy) / det,
        (world.a * dy - world.b * dx) / det,
    ))
}

/// Visit `slot`'s children in PAINT ORDER: document order, stable-sorted by
/// z-index only when a child actually carries one (the hot path is a
/// straight index walk with zero allocations). Shared by `Walker::paint` and
/// `hit_walk` so hit testing can never disagree with painted stacking.
fn for_children_in_paint_order(
    tree: &Tree,
    styles: &StyleTable,
    slot: u32,
    mut f: impl FnMut(u32),
) {
    let node = &tree.slots[slot as usize];
    let mut needs_sort = false;
    for &cid in &node.children {
        if let Some(cs) = tree.resolve(cid) {
            if style::resolve_z(&tree.slots[cs as usize], styles) != 0 {
                needs_sort = true;
                break;
            }
        }
    }
    if !needs_sort {
        for i in 0..node.children.len() {
            let cid = tree.slots[slot as usize].children[i];
            if let Some(cs) = tree.resolve(cid) {
                f(cs);
            }
        }
    } else {
        let mut order: Vec<(i32, u32)> = Vec::with_capacity(node.children.len());
        for &cid in &node.children {
            if let Some(cs) = tree.resolve(cid) {
                order.push((style::resolve_z(&tree.slots[cs as usize], styles), cs));
            }
        }
        // Stable by construction: sort_by_key on Vec preserves insertion
        // order of equal keys (alloc's stable merge sort).
        order.sort_by_key(|&(z, _)| z);
        for (_, cs) in order {
            f(cs);
        }
    }
}

/// Whether a node CLAIMS a hit at LOCAL point (lx, ly) inside its border
/// box: only nodes that actually paint there do. A background, gradient,
/// bound image, text run — or any `focus:`/`active:` variant styling —
/// claims the whole box; a node whose only ink is a border or bevel ring
/// claims just that visible edge band, so an inset-0 frame overlay (the
/// classic-chrome window edge) decorates its window without swallowing
/// every press inside it. Pure layout containers (and the framework's
/// full-screen overlay/portal layers) pass hits through to whatever paints
/// beneath them, which is what a pointer steered by eye expects: you can
/// press what you can see. This is the engine's stand-in (and the DEFAULT,
/// until a hit-behavior style bit exists) for CSS `pointer-events`.
///
/// Variant records claim even while the CURRENT variant paints nothing —
/// hover-styled hotspots must be reachable before they are hovered, and a
/// hit result must not flip with the focus state it itself produces (no
/// hysteresis). A focusable with no paint in ANY variant gives no visual
/// feedback either — give it a bg (any alpha > 0) to make it a hit target.
/// Rounded/arc shapes claim their full box (corner approximation).
#[allow(clippy::too_many_arguments)]
fn claims_hit(
    node: &crate::tree::Node,
    r: &style::Resolved,
    styles: &StyleTable,
    lx: f32,
    ly: f32,
    w: f32,
    h: f32,
) -> bool {
    if node.node_type == spec::NodeType::Text as u8 {
        return true; // the glyph run
    }
    if node.node_type == spec::NodeType::Image as u8 && node.tex >= 0 {
        return true;
    }
    if alpha(r.bg_color) > 0
        || (r.grad_dir != NO_GRADIENT && r.grad_dir <= spec::GradDir::ToRight as u32)
        || styles
            .record(node.style_id)
            .is_some_and(|rec| !rec.focus.is_empty() || !rec.active.is_empty())
    {
        return true;
    }
    // Border/bevel-only ink: claim the edge band it actually paints.
    let mut band = 0.0f32;
    if r.border_width > 0.0 && alpha(r.border_color) > 0 {
        band = band.max(r.border_width);
    }
    if (r.bevel_outer_light | r.bevel_outer_dark | r.bevel_inner_light | r.bevel_inner_dark) != 0
        && r.bevel_width > 0.0
    {
        band = band.max(r.bevel_width * 2.0); // two nested rings
    }
    band > 0.0 && (lx < band || ly < band || lx >= w - band || ly >= h - band)
}

/// Topmost node at a logical point (spec op hitTest) — paint-order hit
/// testing over the laid-out tree: the winner is the LAST node in paint
/// order (document order + z-index) whose border box contains the point AND
/// that paints there (see `claims_hit` — pure layout containers are
/// hit-transparent, but their children are still tested). `display:none`
/// subtrees are skipped, and so are subtrees at effective opacity 0 —
/// paint culls them entirely, and what cannot be seen must not eat hits (a
/// faded-out-but-mounted toast). Partially transparent nodes still claim.
/// `overflow-hidden` clips descendants. A perspective (3D) subtree hits as
/// its context root's border box — only the 2D walk composes a world affine
/// per node (the DevTools inspector shares this limit), and swallowing the
/// hit beats clicking whatever sits BEHIND visible 3D content.
/// Returns the generation-tagged id, or 0.
pub fn hit_test(tree: &Tree, styles: &StyleTable, screen: (f32, f32), x: f32, y: f32) -> i32 {
    hit_test_root(tree, styles, spec::ROOT_ID, screen, x, y)
}

pub fn hit_test_root(
    tree: &Tree,
    styles: &StyleTable,
    root_id: i32,
    screen: (f32, f32),
    x: f32,
    y: f32,
) -> i32 {
    hit_point(tree, styles, root_id, screen, x, y, true, false)
}

/// Topmost node at a logical point by LAYOUT BOX alone (spec op
/// hitTestBounds; the touch hit FACT resolver). The identical walk minus the
/// `claims_hit` ink requirement: pure layout containers claim their box, so
/// a finger in a list's row gap still resolves to the list — UIKit bounds
/// semantics. Everything else (paint order, clips, transforms, opacity
/// culling, 3D contexts) matches `hit_test` exactly.
pub fn hit_test_bounds(
    tree: &Tree,
    styles: &StyleTable,
    screen: (f32, f32),
    x: f32,
    y: f32,
) -> i32 {
    hit_test_bounds_root(tree, styles, spec::ROOT_ID, screen, x, y)
}

pub fn hit_test_bounds_root(
    tree: &Tree,
    styles: &StyleTable,
    root_id: i32,
    screen: (f32, f32),
    x: f32,
    y: f32,
) -> i32 {
    hit_point(tree, styles, root_id, screen, x, y, false, false)
}

/// The hit walk behind the public entries. `snap` follows a
/// `stable_motion_paint` draw so hits match the painted, snapped boxes.
#[allow(clippy::too_many_arguments)]
pub(crate) fn hit_point(
    tree: &Tree,
    styles: &StyleTable,
    root_id: i32,
    screen: (f32, f32),
    x: f32,
    y: f32,
    ink: bool,
    snap: bool,
) -> i32 {
    let Some(root_slot) = tree.resolve(root_id) else {
        return 0;
    };
    let mut hit = 0i32;
    hit_walk(
        tree,
        styles,
        screen,
        root_slot,
        Affine::IDENTITY,
        1.0,
        Clip::viewport(screen),
        x,
        y,
        ink,
        snap,
        &mut hit,
    );
    hit
}

/// Round an axis-aligned affine's translation to whole logical pixels.
fn snap_translation(world: Affine) -> Affine {
    if world.b == 0.0 && world.c == 0.0 {
        Affine {
            tx: roundf(world.tx),
            ty: roundf(world.ty),
            ..world
        }
    } else {
        world
    }
}

#[allow(clippy::too_many_arguments)]
fn hit_walk(
    tree: &Tree,
    styles: &StyleTable,
    screen: (f32, f32),
    slot: u32,
    parent_world: Affine,
    opacity: f32,
    clip: Clip,
    px: f32,
    py: f32,
    ink: bool,
    snap: bool,
    hit: &mut i32,
) {
    // The point is fixed, so a clip that excludes it excludes the node AND
    // every descendant (child clips only shrink).
    if !clip.contains(px, py) {
        return;
    }
    let node = &tree.slots[slot as usize];
    // The last draw measured where the subtree is, unless it changed since.
    let kept = node.ink.get();
    let point = Clip {
        x0: px,
        y0: py,
        x1: px,
        y1: py,
    };
    if kept.epoch == tree.ink_epoch && !tree.walk_all && kept.misses(&parent_world, &point, 1.0) {
        return;
    }
    let r = style::resolve(node, styles, true);
    if r.display == spec::Display::None as u8 {
        return;
    }
    let l = node.layout;
    let mut world = parent_world.then(&local_affine(&l, &r));
    if snap {
        world = snap_translation(world);
    }
    // Effective-opacity-0 subtrees are culled exactly like paint culls them.
    let op = clampf(opacity * r.opacity, 0.0, 1.0);
    if op <= 0.0 {
        return;
    }
    let local = local_point(&world, px, py);
    let inside = local.is_some_and(|(lx, ly)| lx >= 0.0 && lx < l.w && ly >= 0.0 && ly < l.h);
    if inside && r.hit_pass == 0 {
        let (lx, ly) = local.unwrap();
        if !ink || claims_hit(node, &r, styles, lx, ly, l.w, l.h) {
            *hit = node.id(slot);
        }
    }
    // Text children are absorbed into the node's glyph run (mirrors paint).
    if node.node_type == spec::NodeType::Text as u8 {
        return;
    }
    let mut child_clip = clip;
    if r.overflow == spec::Overflow::Hidden as u8 {
        child_clip = clip.intersect(&world_aabb_of(screen, &world, l.w, l.h));
        if !child_clip.contains(px, py) {
            return;
        }
    }
    if r.perspective > 0.0 {
        // 3D context: projected geometry is not point-testable from the 2D
        // walk — the context root claims its own box so clicks never fall
        // through to content painted BEHIND the visible 3D subtree.
        if inside && r.hit_pass == 0 {
            *hit = node.id(slot);
        }
        return;
    }
    for_children_in_paint_order(tree, styles, slot, |cs| {
        hit_walk(
            tree, styles, screen, cs, world, op, child_clip, px, py, ink, snap, hit,
        );
    });
}

/// The slot of the system face among a run's glyphs: a run has one at most.
fn system_slot(glyphs: &[crate::text::GlyphPos], own: u8) -> Option<u8> {
    glyphs.iter().map(|g| g.slot).find(|&slot| slot != own)
}

struct Walker<'a> {
    tree: &'a Tree,
    styles: &'a StyleTable,
    fonts: &'a Fonts,
    font_revisions: &'a [u64; spec::MAX_FONT_SLOTS],
    /// Global vblank counter — drives deterministic sprite frame selection.
    frame: u64,
    /// Viewport bounds in px — every emitted coordinate is clipped to
    /// [0, screen.0] x [0, screen.1] (i16-safe; hosts cap it well under 32k).
    screen: (f32, f32),
    glyph_scratch: Vec<crate::text::GlyphPos>,
    /// Inside a perspective subtree (paint_3d): text always uses the baked
    /// pair there, so the provider-divergence check must not fire.
    in_3d: bool,
    /// Set when a text node's RECORDED provider no longer matches what the
    /// declared-transform path calls for (a paint-only transform changed
    /// since the last relayout, in either direction). Ui::draw() re-decides
    /// and REPAINTS before returning, so no frame with a stale pair ever
    /// leaves draw() (see lib.rs draw()).
    provider_stale: bool,
    /// Set when transformed text met a system glyph without a decoded cell:
    /// its page can only be made after `Fonts::settle`.
    unsettled: bool,
    /// Inside a text group with a glyph on its way: a text draws what it has
    /// shown before of itself (`tree::Shown`).
    waiting: bool,
    /// Inside a text group: the texts drawn whole, which have been shown once
    /// the whole group is.
    whole: Vec<(u32, Shown)>,
    in_group: bool,
    /// Set when a node in the current cached subtree took a frame-dependent
    /// or fallback path (for example a large corner disc counting draws before
    /// baking), so the subtree waits to cache until its DrawList stabilizes.
    unstable_paint: bool,
    /// Core texture slots + free list (baked corner discs allocate lazily
    /// during the walk, through the same slot storage as uploads).
    textures: &'a mut Vec<crate::TexSlot>,
    tex_free: &'a mut Vec<u32>,
    paint_cache: &'a mut PaintCache,
    raster_density: u32,
    /// DevTools: slot to capture the world AABB of (u32::MAX = none).
    inspect_slot: u32,
    /// World AABB of `inspect_slot`, set when the walk reaches it.
    inspect_hit: Option<Clip>,
    /// Painted text runs, while a capture is armed (DrawList::capture_texts).
    texts: Option<Vec<TextBox>>,
    /// The capture's subtree root, and whether the walk is inside it.
    capture_slot: u32,
    capturing: bool,
}

/// What a walk left for `Ui::draw` besides the DrawList.
pub struct Built {
    /// DevTools: the inspected node's world AABB, and the box drawn for it.
    pub target: Option<(f32, f32, f32, f32)>,
    pub drawn: Option<(f32, f32, f32, f32)>,
    /// The list is wrong until the text providers are decided again.
    pub provider_stale: bool,
    /// Transformed text left out glyphs whose cells are not decoded yet.
    pub unsettled: bool,
}

/// Build the full DrawList for the current (laid-out) tree. `frame` is the
/// core's vblank counter (Ui.frame); animated sprites pick their cell from it.
/// `screen` is the viewport every coordinate is clipped to. `cursor` is the
/// virtual cursor sprite as (tex handle, x, y, w, h) — its TEX_QUAD is
/// appended after everything else (topmost), outside layout and hit_test.
#[allow(clippy::too_many_arguments)]
pub fn build(
    tree: &Tree,
    styles: &StyleTable,
    fonts: &Fonts,
    font_revisions: &[u64; spec::MAX_FONT_SLOTS],
    frame: u64,
    screen: (f32, f32),
    textures: &mut Vec<crate::TexSlot>,
    tex_free: &mut Vec<u32>,
    paint_cache: &mut PaintCache,
    raster_density: u32,
    dl: &mut DrawList,
    inspect_id: i32,
    inspect_prev: Option<(f32, f32, f32, f32)>,
    cursor: Option<(u32, f32, f32, f32, f32)>,
) -> Built {
    build_root(
        tree,
        styles,
        fonts,
        font_revisions,
        frame,
        spec::ROOT_ID,
        screen,
        textures,
        tex_free,
        paint_cache,
        raster_density,
        dl,
        inspect_id,
        inspect_prev,
        cursor,
    )
}

/// Build one independent output root into its own DrawList while sharing the
/// Ui resource tables and frame clock.
#[allow(clippy::too_many_arguments)]
pub fn build_root(
    tree: &Tree,
    styles: &StyleTable,
    fonts: &Fonts,
    font_revisions: &[u64; spec::MAX_FONT_SLOTS],
    frame: u64,
    root_id: i32,
    screen: (f32, f32),
    textures: &mut Vec<crate::TexSlot>,
    tex_free: &mut Vec<u32>,
    paint_cache: &mut PaintCache,
    raster_density: u32,
    dl: &mut DrawList,
    inspect_id: i32,
    inspect_prev: Option<(f32, f32, f32, f32)>,
    cursor: Option<(u32, f32, f32, f32, f32)>,
) -> Built {
    dl.words.clear();
    paint_cache.begin_draw(frame);
    // DevTools (docs/DEVTOOLS.md): slot of the inspected node, u32::MAX = none.
    // Nodes inside a perspective subtree take the paint_3d path and are not
    // captured (only the 2D walk composes a world Affine per node).
    let inspect_slot = if inspect_id != 0 {
        tree.resolve(inspect_id).unwrap_or(u32::MAX)
    } else {
        u32::MAX
    };
    let cache_allowed = inspect_id == 0
        && dl.capture_texts == 0
        && !fonts.native_active()
        && (0..spec::MAX_FONT_SLOTS).all(|slot| {
            fonts
                .atlas(slot as u8)
                .is_none_or(|atlas| atlas.stream.is_none())
        });
    paint_cache.subtrees.prepare(
        tree,
        cache_allowed,
        dl.stable_motion_paint,
        fonts.system_epoch(),
    );
    let mut w = Walker {
        tree,
        styles,
        fonts,
        font_revisions,
        frame,
        screen,
        glyph_scratch: Vec::new(),
        textures,
        tex_free,
        paint_cache,
        raster_density,
        inspect_slot,
        inspect_hit: None,
        texts: if dl.capture_texts != 0 {
            Some(Vec::new())
        } else {
            None
        },
        capture_slot: if dl.capture_texts != 0 {
            tree.resolve(dl.capture_texts).unwrap_or(u32::MAX)
        } else {
            u32::MAX
        },
        capturing: false,
        in_3d: false,
        provider_stale: false,
        unsettled: false,
        waiting: false,
        whole: Vec::new(),
        in_group: false,
        unstable_paint: false,
    };
    let Some(root_slot) = tree.resolve(root_id) else {
        return Built {
            target: None,
            drawn: None,
            provider_stale: false,
            unsettled: false,
        };
    };
    w.paint(
        root_slot,
        Affine::IDENTITY,
        1.0,
        Clip::viewport(screen),
        false,
        dl,
    );
    let (provider_stale, unsettled) = (w.provider_stale, w.unsettled);
    // A stale provider repaints this list; the capture waits for that pass.
    if let Some(texts) = w.texts.take() {
        if !provider_stale && !unsettled {
            dl.texts = texts;
            dl.capture_texts = 0;
        }
    }
    let target = w
        .inspect_hit
        .map(|c| (c.x0, c.y0, c.x1 - c.x0, c.y1 - c.y0));
    // Highlight glide: the drawn box exponentially approaches the target
    // (~0.35/draw ≈ converged in 6 draws), so switching the inspected node
    // slides the box across the screen instead of teleporting it. draw()
    // runs every vblank even while debug-paused, so the glide stays live in
    // a frozen world. Purely visual — debugRectXY/WH report the target.
    let drawn = match (target, inspect_prev) {
        (Some(t), Some(p)) => {
            const K: f32 = 0.35;
            let d = (
                p.0 + (t.0 - p.0) * K,
                p.1 + (t.1 - p.1) * K,
                p.2 + (t.2 - p.2) * K,
                p.3 + (t.3 - p.3) * K,
            );
            let close = (d.0 - t.0).abs() < 0.5
                && (d.1 - t.1).abs() < 0.5
                && (d.2 - t.2).abs() < 0.5
                && (d.3 - t.3).abs() < 0.5;
            Some(if close { t } else { d })
        }
        (Some(t), None) => Some(t), // first appearance: no glide-from-nowhere
        (None, _) => None,
    };
    if let Some((x, y, bw, bh)) = drawn {
        w.emit_highlight(
            dl,
            &Clip {
                x0: x,
                y0: y,
                x1: x + bw,
                y1: y + bh,
            },
        );
    }
    // Virtual cursor sprite: appended last so nothing paints over it (even
    // the DevTools highlight sits under the pointer the user is steering).
    if let Some((tex, cx, cy, cw, ch)) = cursor {
        w.emit_tex_quad(
            dl,
            &Affine::translate(cx, cy),
            cw,
            ch,
            tex,
            1.0,
            &Clip::viewport(screen),
            0.0,
            0.0,
            1.0,
            1.0,
        );
    }
    Built {
        target,
        drawn,
        provider_stale,
        unsettled,
    }
}

impl<'a> Walker<'a> {
    #[inline]
    fn record_texture(&mut self, handle: u32) {
        self.paint_cache.subtrees.record_texture(handle);
    }

    fn paint(
        &mut self,
        slot: u32,
        parent_world: Affine,
        opacity: f32,
        clip: Clip,
        in_transform: bool,
        dl: &mut DrawList,
    ) {
        let node = &self.tree.slots[slot as usize];
        if !self.in_group
            && !self.waiting
            && self.paint_cache.subtrees.can_cache(slot)
            && ((node.node_type == spec::NodeType::Text as u8
                && (!node.text.is_empty() || !node.children.is_empty()))
                || (node.node_type == spec::NodeType::View as u8 && !node.children.is_empty()))
        {
            let context = [
                parent_world.a.to_bits(),
                parent_world.b.to_bits(),
                parent_world.c.to_bits(),
                parent_world.d.to_bits(),
                parent_world.tx.to_bits(),
                parent_world.ty.to_bits(),
                opacity.to_bits(),
                clip.x0.to_bits(),
                clip.y0.to_bits(),
                clip.x1.to_bits(),
                clip.y1.to_bits(),
                self.screen.0.to_bits(),
                self.screen.1.to_bits(),
            ];
            let version = self.tree.paint_revision(slot);
            let textures = &self.textures;
            let frame = self.frame;
            if self.paint_cache.subtrees.replay(
                slot,
                version,
                context,
                &mut dl.words,
                |handle| {
                    crate::tex_resolve(textures, handle).is_some()
                        && crate::touch_texture(textures, handle as u32, frame)
                },
            ) {
                return;
            }
            let prev_unstable = self.unstable_paint;
            let prev_unsettled = self.unsettled;
            let prev_provider_stale = self.provider_stale;
            self.unstable_paint = false;
            self.unsettled = false;
            self.provider_stale = false;
            let start = dl.words.len();
            let mark = self.paint_cache.subtrees.begin_subtree();
            let misses = self.fonts.misses.get();
            let pending = self.fonts.pending();
            self.paint_node(slot, parent_world, opacity, clip, in_transform, dl);
            let child_unstable = self.unstable_paint;
            let child_unsettled = self.unsettled;
            let child_provider_stale = self.provider_stale;
            self.unstable_paint = prev_unstable || child_unstable;
            self.unsettled = prev_unsettled || child_unsettled;
            self.provider_stale = prev_provider_stale || child_provider_stale;
            let may_store = !child_provider_stale
                && !child_unsettled
                && !child_unstable
                && self.fonts.misses.get() == misses
                && self.fonts.pending() == pending;
            self.paint_cache.subtrees.finish_subtree(
                slot,
                version,
                context,
                &dl.words[start..],
                mark,
                may_store,
            );
            return;
        }
        // A text capture reads one subtree: the walk is inside it from its
        // root down.
        if slot == self.capture_slot && !self.capturing {
            self.capturing = true;
            self.paint_node(slot, parent_world, opacity, clip, in_transform, dl);
            self.capturing = false;
            return;
        }
        self.paint_node(slot, parent_world, opacity, clip, in_transform, dl);
    }

    fn paint_node(
        &mut self,
        slot: u32,
        parent_world: Affine,
        opacity: f32,
        clip: Clip,
        in_transform: bool,
        dl: &mut DrawList,
    ) {
        let node = &self.tree.slots[slot as usize];
        // A subtree at effective opacity 0 paints nothing; cull it before
        // resolving the full style and composing its transform. The
        // inspected node still needs its world box, so it takes the full path.
        if slot != self.inspect_slot
            && clampf(
                opacity * style::resolve_opacity(node, self.styles),
                0.0,
                1.0,
            ) <= 0.0
        {
            return;
        }
        // Neither does one that is nowhere near the clip. An inspected node
        // reports its box wherever it is.
        if self.inspect_slot == u32::MAX
            && !self.tree.walk_all
            && ink::of(self.tree, self.styles, self.fonts, slot).misses(&parent_world, &clip, REACH)
        {
            return;
        }
        #[cfg(feature = "counters")]
        self.tree.walked.set(self.tree.walked.get() + 1);
        let r = style::resolve(node, self.styles, true);
        debug_assert_eq!(
            style::resolve_opacity(node, self.styles).to_bits(),
            r.opacity.to_bits()
        );
        // The provider gate accumulates EXACTLY like layout.rs build() —
        // one shared predicate (Resolved::declares_transform), so the draw
        // walk and the layout record can only diverge when a transform
        // VALUE changed since the last relayout, never on equivalent-but-
        // differently-composed matrices (a scale canceled by a child's
        // inverse must not oscillate the record).
        let in_transform = in_transform || r.declares_transform();
        if r.display == spec::Display::None as u8 {
            return;
        }
        let l = node.layout;
        let mut world = parent_world.then(&local_affine(&l, &r));
        if dl.stable_motion_paint {
            world = snap_translation(world);
        }
        // DevTools: capture the inspected node's border-box world AABB
        // (before the opacity cull so transparent nodes still highlight).
        if slot == self.inspect_slot {
            self.inspect_hit = Some(self.world_aabb(&world, l.w, l.h));
        }
        let op = clampf(opacity * r.opacity, 0.0, 1.0);
        if op <= 0.0 {
            return;
        }

        // -- background + shadow --------------------------------------------
        let has_grad = r.grad_dir != NO_GRADIENT && r.grad_dir <= spec::GradDir::ToRight as u32;
        let bg_color = scale_alpha(r.bg_color, op);
        let border_color = scale_alpha(r.border_color, op);
        let rounded_border = r.radius > 0.0 && r.border_width > 0.0 && alpha(border_color) > 0;
        let rounded_ring = rounded_border && (has_grad || alpha(bg_color) > 0);

        if r.shadow > 0 && (alpha(bg_color) > 0 || has_grad) {
            self.emit_shadow(dl, &world, l.w, l.h, r.radius, r.shadow, op, &clip);
        }

        let is_arc = r.arc_width > 0.0 && r.arc_sweep != 0.0;
        if is_arc {
            // Arc primitive: the bg color strokes an annular sector instead
            // of filling the box (spec.ts PROP.arcStart/arcSweep/arcWidth).
            if alpha(bg_color) > 0 {
                self.emit_arc(dl, &world, l.w, l.h, &r, bg_color, &clip);
            }
        } else if rounded_ring {
            self.emit_rounded_box(
                dl,
                &world,
                0.0,
                0.0,
                l.w,
                l.h,
                r.radius,
                Fill::Flat(border_color),
                &clip,
            );
            let bw = r.border_width.min(l.w * 0.5).min(l.h * 0.5);
            if has_grad {
                let fill = Fill::Grad {
                    from: scale_alpha(r.grad_from, op),
                    via: r.grad_via_pos.is_finite().then(|| {
                        (
                            scale_alpha(r.grad_via, op),
                            clampf(r.grad_via_pos, 0.0, 1.0),
                        )
                    }),
                    to: scale_alpha(r.grad_to, op),
                    dir: r.grad_dir,
                };
                self.emit_rounded_box(
                    dl,
                    &world,
                    bw,
                    bw,
                    l.w - bw,
                    l.h - bw,
                    (r.radius - bw).max(0.0),
                    fill,
                    &clip,
                );
            } else {
                self.emit_rounded_box(
                    dl,
                    &world,
                    bw,
                    bw,
                    l.w - bw,
                    l.h - bw,
                    (r.radius - bw).max(0.0),
                    Fill::Flat(bg_color),
                    &clip,
                );
            }
        } else if has_grad {
            let fill = Fill::Grad {
                from: scale_alpha(r.grad_from, op),
                via: r.grad_via_pos.is_finite().then(|| {
                    (
                        scale_alpha(r.grad_via, op),
                        clampf(r.grad_via_pos, 0.0, 1.0),
                    )
                }),
                to: scale_alpha(r.grad_to, op),
                dir: r.grad_dir,
            };
            self.emit_rounded_box(dl, &world, 0.0, 0.0, l.w, l.h, r.radius, fill, &clip);
        } else if alpha(bg_color) > 0 {
            self.emit_rounded_box(
                dl,
                &world,
                0.0,
                0.0,
                l.w,
                l.h,
                r.radius,
                Fill::Flat(bg_color),
                &clip,
            );
        }

        // -- border: 4 inset strips ------------------------------------------
        let bw = r.border_width;
        if !rounded_ring && bw > 0.0 && alpha(border_color) > 0 {
            if rounded_border {
                self.emit_rounded_border(
                    dl,
                    &world,
                    0.0,
                    0.0,
                    l.w,
                    l.h,
                    r.radius,
                    bw,
                    Fill::Flat(border_color),
                    &clip,
                );
            } else {
                let bc = Fill::Flat(border_color);
                let bwx = bw.min(l.w * 0.5);
                let bwy = bw.min(l.h * 0.5);
                self.emit_box(dl, &world, 0.0, 0.0, l.w, bwy, bc, &clip); // top
                self.emit_box(dl, &world, 0.0, l.h - bwy, l.w, l.h, bc, &clip); // bottom
                self.emit_box(dl, &world, 0.0, bwy, bwx, l.h - bwy, bc, &clip); // left
                self.emit_box(dl, &world, l.w - bwx, bwy, l.w, l.h - bwy, bc, &clip);
                // right
            }
        }

        // -- bevel rings: classic-chrome 3D edges (spec.ts PROP.bevelOuter*..) --
        // Two nested inset rings of 4 strips each. Per ring, light paints
        // top+left first, then dark paints bottom+right FULL-LENGTH, so dark
        // owns the shared corners (98.css box-shadow stacking). Square only:
        // radius > 0 disables bevels (the compiler rejects the combination).
        if (r.bevel_outer_light | r.bevel_outer_dark | r.bevel_inner_light | r.bevel_inner_dark)
            != 0
            && r.bevel_width > 0.0
            && r.radius <= 0.0
            && !is_arc
        {
            let bvw = r.bevel_width;
            let rings = [
                (0.0, r.bevel_outer_light, r.bevel_outer_dark),
                (bvw, r.bevel_inner_light, r.bevel_inner_dark),
            ];
            for &(inset, light, dark) in rings.iter() {
                let light = scale_alpha(light, op);
                let dark = scale_alpha(dark, op);
                if alpha(light) == 0 && alpha(dark) == 0 {
                    continue;
                }
                let (x0, y0, x1, y1) = (inset, inset, l.w - inset, l.h - inset);
                // Skip rings the box is too small to hold (deterministic guard).
                if x1 - x0 < bvw * 2.0 || y1 - y0 < bvw * 2.0 {
                    continue;
                }
                if alpha(light) > 0 {
                    let fl = Fill::Flat(light);
                    self.emit_box(dl, &world, x0, y0, x1, y0 + bvw, fl, &clip); // top
                    self.emit_box(dl, &world, x0, y0, x0 + bvw, y1, fl, &clip); // left
                }
                if alpha(dark) > 0 {
                    let fd = Fill::Flat(dark);
                    self.emit_box(dl, &world, x0, y1 - bvw, x1, y1, fd, &clip); // bottom
                    self.emit_box(dl, &world, x1 - bvw, y0, x1, y1, fd, &clip); // right
                }
            }
        }

        // -- text run ----------------------------------------------------------
        if node.node_type == spec::NodeType::Text as u8 {
            self.emit_text(dl, slot, node, &r, &world, op, &clip, l.w, in_transform);
            // Text children are absorbed into the run — do not recurse.
            return;
        }

        // -- image / animated sprite -------------------------------------------
        if node.node_type == spec::NodeType::Image as u8 && node.tex >= 0 {
            // Plain image samples the whole texture; a sprite samples the
            // current frame's atlas cell (auto-played from the vblank counter).
            let (fu0, fv0, fu1, fv1) = if node.sprite_frames > 0 {
                let cols = node.sprite_cols.max(1) as u32;
                let rows = (node.sprite_frames as u32).div_ceil(cols);
                let step = node.sprite_step.max(1) as u64;
                let elapsed = self.frame.wrapping_sub(node.sprite_start);
                let idx = ((elapsed / step) % node.sprite_frames as u64) as u32;
                let (cx, cy) = (idx % cols, idx / cols);
                (
                    cx as f32 / cols as f32,
                    cy as f32 / rows as f32,
                    (cx + 1) as f32 / cols as f32,
                    (cy + 1) as f32 / rows as f32,
                )
            } else {
                (0.0, 0.0, 1.0, 1.0)
            };
            self.emit_tex_quad(
                dl,
                &world,
                l.w,
                l.h,
                node.tex as u32,
                op,
                &clip,
                fu0,
                fv0,
                fu1,
                fv1,
            );
        }

        // -- children (overflow-hidden scissor around them; z-index stable
        //    sort within siblings) ---------------------------------------------
        let mut child_clip = clip;
        let mut scissored = false;
        if r.overflow == spec::Overflow::Hidden as u8 {
            // Scissor rects are axis-aligned: rotated clip boxes use the AABB
            // of the transformed rect (conservative).
            let rect = self.world_aabb(&world, l.w, l.h);
            child_clip = clip.intersect(&rect);
            if child_clip.is_empty() {
                return; // nothing of the subtree can be visible
            }
            dl.words.push(spec::draw_op::SCISSOR);
            dl.words.push(xy_word(child_clip.x0, child_clip.y0));
            dl.words.push(wh_word(
                child_clip.x1 - child_clip.x0,
                child_clip.y1 - child_clip.y0,
            ));
            scissored = true;
        }

        if r.perspective > 0.0 {
            // 3D context root: the subtree composes 3x4 matrices, projects
            // through r.perspective about this node's center and painter-sorts.
            self.paint_3d(slot, &world, op, &child_clip, dl, r.perspective, l.w, l.h);
            if scissored {
                dl.words.push(spec::draw_op::SCISSOR_POP);
            }
            return;
        }

        if r.text_group != 0 && !self.in_group && self.fonts.can_wait() {
            self.paint_text_group(slot, world, op, child_clip, in_transform, dl);
        } else {
            self.paint_children(slot, world, op, child_clip, in_transform, dl);
        }

        if scissored {
            dl.words.push(spec::draw_op::SCISSOR_POP);
        }
    }

    /// Children in paint order — shared with hit_walk so pointer hits can
    /// never disagree with painted stacking.
    fn paint_children(
        &mut self,
        slot: u32,
        world: Affine,
        opacity: f32,
        clip: Clip,
        in_transform: bool,
        dl: &mut DrawList,
    ) {
        let (tree, styles) = (self.tree, self.styles);
        for_children_in_paint_order(tree, styles, slot, |cs| {
            self.paint(cs, world, opacity, clip, in_transform, dl);
        });
    }

    /// The children of a text group (PROP textGroup). When a glyph of one of
    /// its texts is on its way, what they drew is taken back: a group that
    /// has shown nothing yet stays empty, and one that has shows that much.
    fn paint_text_group(
        &mut self,
        slot: u32,
        world: Affine,
        opacity: f32,
        clip: Clip,
        in_transform: bool,
        dl: &mut DrawList,
    ) {
        let pending = self.fonts.pending();
        let words = dl.words.len();
        let texts = self.texts.as_ref().map_or(0, Vec::len);
        self.in_group = true;
        self.paint_children(slot, world, opacity, clip, in_transform, dl);
        let whole = core::mem::take(&mut self.whole);
        if self.fonts.pending() == pending {
            for (slot, shown) in whole {
                self.tree.slots[slot as usize].shown.set(shown);
            }
        } else {
            dl.words.truncate(words);
            if let Some(captured) = self.texts.as_mut() {
                captured.truncate(texts);
            }
            // Placed now, but not shown: the next frame meets them again.
            for (slot, _) in whole {
                self.paint_cache.layouts.remove(&slot);
            }
            if self.has_shown(slot) {
                self.waiting = true;
                self.paint_children(slot, world, opacity, clip, in_transform, dl);
                self.waiting = false;
            }
        }
        self.in_group = false;
    }

    /// Whether a text under `slot` starts with what it showed before.
    fn has_shown(&self, slot: u32) -> bool {
        let node = &self.tree.slots[slot as usize];
        if node.node_type == spec::NodeType::Text as u8 {
            let mut run = alloc::string::String::new();
            collect_run_of(self.tree, node, &mut run);
            return node.shown.get().prefix(&run) > 0;
        }
        let mut children = node.children.iter().filter_map(|&id| self.tree.resolve(id));
        children.any(|child| self.has_shown(child))
    }

    // ---- 3D context ---------------------------------------------------------

    /// Paint the subtree of a perspective root: collect projected quads and
    /// glyph runs depth-first, painter-sort by camera-space depth (far first),
    /// then clip + emit. `w`/`h` are the root's layout size (the perspective
    /// origin sits at its center, CSS default).
    #[allow(clippy::too_many_arguments)]
    fn paint_3d(
        &mut self,
        root_slot: u32,
        root_world: &Affine,
        opacity: f32,
        clip: &Clip,
        dl: &mut DrawList,
        distance: f32,
        w: f32,
        h: f32,
    ) {
        // Text under a perspective root always uses the baked pair; the
        // provider-divergence check is suspended for the subtree.
        let was_3d = self.in_3d;
        self.in_3d = true;
        let (cx, cy) = (w * 0.5, h * 0.5);
        let mut items: Vec<(f32, Item3)> = Vec::new();
        let mut tex_cells: Vec<TexCell> = Vec::new();
        let root = &self.tree.slots[root_slot as usize];
        let children: Vec<i32> = root.children.clone();
        for cid in children {
            if let Some(cs) = self.tree.resolve(cid) {
                self.collect_3d(
                    cs,
                    &Mat34::IDENTITY,
                    opacity,
                    root_world,
                    distance,
                    cx,
                    cy,
                    &mut items,
                    &mut tex_cells,
                );
            }
        }
        // Painter's algorithm: farthest (smallest camera z) first. total_cmp
        // keeps this deterministic; stable sort preserves tree order for ties.
        items.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (_, item) in items {
            match item {
                Item3::Quad { pts, color } => {
                    let poly = pts.map(|(x, y)| ClipVert {
                        x,
                        y,
                        color: unpack(color),
                        u: 0.0,
                        v: 0.0,
                    });
                    clip_fan(&poly, clip, |a, b, c| {
                        emit_tri(dl, a, b, c, clip, self.screen)
                    });
                }
                Item3::TexMesh {
                    cell_start,
                    cell_end,
                    tex,
                    modulate,
                } => {
                    if !crate::touch_texture(&self.textures[..], tex, self.frame) {
                        continue;
                    }
                    for cell in &tex_cells[cell_start..cell_end] {
                        let poly: [ClipVert; 4] = core::array::from_fn(|i| {
                            let ((x, y), (u, v)) = (cell.pts[i], cell.uv[i]);
                            ClipVert {
                                x,
                                y,
                                color: [255.0; 4],
                                u,
                                v,
                            }
                        });
                        clip_fan(&poly, clip, |a, b, c| {
                            emit_tex_tri(dl, tex, modulate, a, b, c, clip, self.screen)
                        });
                    }
                }
                Item3::Run {
                    slot,
                    origin,
                    opacity,
                } => {
                    // (borrows through the walker's &'a Tree field, so the
                    // node ref is not tied to &mut self)
                    let node = &self.tree.slots[slot as usize];
                    let r = style::resolve(node, self.styles, true);
                    let anchor = Affine::translate(origin.0, origin.1);
                    self.emit_text(
                        dl,
                        slot,
                        node,
                        &r,
                        &anchor,
                        opacity,
                        clip,
                        node.layout.w,
                        true,
                    );
                }
            }
        }
        self.in_3d = was_3d;
    }

    /// Depth-first 3D collection. `m` maps node-local 3D coords into the
    /// context root's local space; projection happens here so every painted
    /// box becomes one projected painter item + depth key; textured images
    /// retain their subdivided cells inside one mesh item for host batching.
    #[allow(clippy::too_many_arguments)]
    fn collect_3d(
        &self,
        slot: u32,
        m: &Mat34,
        opacity: f32,
        root_world: &Affine,
        distance: f32,
        cx: f32,
        cy: f32,
        items: &mut Vec<(f32, Item3)>,
        tex_cells: &mut Vec<TexCell>,
    ) {
        let node = &self.tree.slots[slot as usize];
        let r = style::resolve(node, self.styles, true);
        if r.display == spec::Display::None as u8 {
            return;
        }
        let op = opacity * clampf(r.opacity, 0.0, 1.0);
        if op <= 0.0 {
            return;
        }
        let l = node.layout;
        // Local matrix, canonical function order (matches the CSS transform
        // lists this models: translate/translateZ leftmost, then rotate,
        // rotateX, rotateY, skewX, with 2D scale innermost), conjugated
        // around the transform origin.
        let (ox, oy) = (l.w * (0.5 + r.origin_x), l.h * (0.5 + r.origin_y));
        let mut local = Mat34::translate(l.x + r.translate_x, l.y + r.translate_y, r.translate_z)
            .then(&Mat34::translate(ox, oy, 0.0));
        if r.rotate != 0.0 {
            local = local.then(&Mat34::rot_z(r.rotate));
        }
        if r.rotate_x != 0.0 {
            local = local.then(&Mat34::rot_x(r.rotate_x));
        }
        if r.rotate_y != 0.0 {
            local = local.then(&Mat34::rot_y(r.rotate_y));
        }
        if r.skew_x != 0.0 {
            local = local.then(&Mat34::skew_x(r.skew_x));
        }
        let (sx, sy) = (r.scale * r.scale_x, r.scale * r.scale_y);
        if sx != 1.0 || sy != 1.0 {
            local = local.then(&Mat34::scale(sx, sy));
        }
        local = local.then(&Mat34::translate(-ox, -oy, 0.0));
        let m2 = m.then(&local);

        let project = |x: f32, y: f32| -> ((f32, f32), f32) {
            let (px, py, pz) = m2.apply(x, y, 0.0);
            let denom = (distance - pz).max(1.0); // near guard
            let f = distance / denom;
            let lx = cx + (px - cx) * f;
            let ly = cy + (py - cy) * f;
            (root_world.apply(lx, ly), pz)
        };

        // Background -> one flat quad (gradients flatten to the mid-blend;
        // radius/border/shadow are outside the 3D contract).
        let color = if r.grad_dir != NO_GRADIENT && r.grad_dir <= spec::GradDir::ToRight as u32 {
            gradient_color(
                r.grad_from,
                r.grad_via_pos
                    .is_finite()
                    .then(|| (r.grad_via, clampf(r.grad_via_pos, 0.0, 1.0))),
                r.grad_to,
                0.5,
            )
        } else {
            r.bg_color
        };
        let color = scale_alpha(color, op);
        if alpha(color) > 0 && l.w > 0.0 && l.h > 0.0 {
            let c0 = project(0.0, 0.0);
            let c1 = project(l.w, 0.0);
            let c2 = project(l.w, l.h);
            let c3 = project(0.0, l.h);
            let depth = (c0.1 + c1.1 + c2.1 + c3.1) * 0.25;
            items.push((
                depth,
                Item3::Quad {
                    pts: [c0.0, c1.0, c2.0, c3.0],
                    color,
                },
            ));
        }
        if node.node_type == spec::NodeType::Image as u8 && node.tex >= 0 && l.w > 0.0 && l.h > 0.0
        {
            let (fu0, fv0, fu1, fv1) = if node.sprite_frames > 0 {
                let cols = node.sprite_cols.max(1) as u32;
                let rows = (node.sprite_frames as u32).div_ceil(cols);
                let step = node.sprite_step.max(1) as u64;
                let elapsed = self.frame.wrapping_sub(node.sprite_start);
                let idx = ((elapsed / step) % node.sprite_frames as u64) as u32;
                let (cx2, cy2) = (idx % cols, idx / cols);
                (
                    cx2 as f32 / cols as f32,
                    cy2 as f32 / rows as f32,
                    (cx2 + 1) as f32 / cols as f32,
                    (cy2 + 1) as f32 / rows as f32,
                )
            } else {
                (0.0, 0.0, 1.0, 1.0)
            };
            let c0 = project(0.0, 0.0);
            let c1 = project(l.w, 0.0);
            let c2 = project(l.w, l.h);
            let c3 = project(0.0, l.h);
            // Perspective-correct subdivision. TEX_TRI sampling is affine in
            // screen space (spec, PSP-authentic): exact when the projection
            // factor is constant across the quad, but a foreshortened quad's
            // interior texture lines visibly KINK along the triangle diagonal
            // (found on PSP hardware with perspective-tilted images). Split
            // into a grid sized by the perspective variation per axis — each
            // cell's corners get projectively correct UVs, and the residual
            // per-cell affine error shrinks quadratically. Flat or affine
            // mappings stay a single quad, byte-identical to before.
            let fz = |pz: f32| distance / (distance - pz).max(1.0);
            let (f0, f1, f2, f3) = (fz(c0.1), fz(c1.1), fz(c2.1), fz(c3.1));
            let ratio = |a: f32, b: f32| if a > b { a / b } else { b / a };
            let hvar = ratio(f0, f1).max(ratio(f3, f2));
            let vvar = ratio(f0, f3).max(ratio(f1, f2));
            let seg = |v: f32| -> u32 {
                if v <= 1.02 {
                    1
                } else {
                    (1.0 + (v - 1.0) * 16.0).min(8.0) as u32
                }
            };
            let (nx, ny) = (seg(hvar), seg(vvar));
            let modulate = scale_alpha(0xffff_ffff, op);
            // Sort and emit at IMAGE granularity, matching the painter unit
            // used before subdivision was introduced. Sorting every cell
            // globally makes coplanar images (notably a cover + reflection)
            // interleave texture handles, defeating the PSP GE backend's
            // consecutive-TEX_TRI batching and multiplying binds/flushes.
            let mesh_depth = (c0.1 + c1.1 + c2.1 + c3.1) * 0.25 + 0.005;
            let cell_start = tex_cells.len();
            if nx == 1 && ny == 1 {
                tex_cells.push(TexCell {
                    depth: mesh_depth,
                    pts: [c0.0, c1.0, c2.0, c3.0],
                    uv: [(fu0, fv0), (fu1, fv0), (fu1, fv1), (fu0, fv1)],
                });
            } else {
                for j in 0..ny {
                    for i in 0..nx {
                        let (t0, t1) = (i as f32 / nx as f32, (i + 1) as f32 / nx as f32);
                        let (s0, s1) = (j as f32 / ny as f32, (j + 1) as f32 / ny as f32);
                        let g0 = project(l.w * t0, l.h * s0);
                        let g1 = project(l.w * t1, l.h * s0);
                        let g2 = project(l.w * t1, l.h * s1);
                        let g3 = project(l.w * t0, l.h * s1);
                        let depth = (g0.1 + g1.1 + g2.1 + g3.1) * 0.25 + 0.005;
                        let (u0, u1) = (fu0 + (fu1 - fu0) * t0, fu0 + (fu1 - fu0) * t1);
                        let (v0, v1) = (fv0 + (fv1 - fv0) * s0, fv0 + (fv1 - fv0) * s1);
                        tex_cells.push(TexCell {
                            depth,
                            pts: [g0.0, g1.0, g2.0, g3.0],
                            uv: [(u0, v0), (u1, v0), (u1, v1), (u0, v1)],
                        });
                    }
                }
            }
            let cell_end = tex_cells.len();
            // Stable insertion sort: a mesh has at most 64 cells, so this
            // preserves the former far-to-near cell order without another
            // temporary allocation inside the frame loop.
            for i in cell_start + 1..cell_end {
                let mut j = i;
                while j > cell_start
                    && tex_cells[j]
                        .depth
                        .total_cmp(&tex_cells[j - 1].depth)
                        .is_lt()
                {
                    tex_cells.swap(j, j - 1);
                    j -= 1;
                }
            }
            items.push((
                mesh_depth,
                Item3::TexMesh {
                    cell_start,
                    cell_end,
                    tex: node.tex as u32,
                    modulate,
                },
            ));
        }
        if node.node_type == spec::NodeType::Text as u8 {
            // Glyphs anchor at the projected text origin and stay upright
            // (the 2D rotation contract). Depth = the anchor's z.
            let ((sx, sy), z) = project(0.0, 0.0);
            items.push((
                z + 0.01,
                Item3::Run {
                    slot,
                    origin: (sx, sy),
                    opacity: op,
                },
            ));
            return; // text children are absorbed into the run
        }
        for &cid in &node.children {
            if let Some(cs) = self.tree.resolve(cid) {
                self.collect_3d(cs, &m2, op, root_world, distance, cx, cy, items, tex_cells);
            }
        }
    }

    /// Rasterize an annular sector ("stroke arc" with round caps) as
    /// alpha-covered RECT runs — deterministic 2x2 supersampled coverage.
    /// A rotated circle is a circle: under a rotated world the centre goes
    /// through the affine, the radius scale is the length of the world's
    /// second column (`world.d` when axis-aligned) and the two end
    /// directions go through the world's linear part. A skew or a
    /// non-uniform scale still draws a circle, not the ellipse. A mirrored
    /// world (determinant <= 0) would flip the sweep and draws nothing.
    fn emit_arc(
        &self,
        dl: &mut DrawList,
        world: &Affine,
        w: f32,
        h: f32,
        r: &style::Resolved,
        color: u32,
        clip: &Clip,
    ) {
        // The axis-aligned path keeps its exact arithmetic (goldens).
        let axis = world.is_axis_aligned();
        if !axis && world.a * world.d - world.b * world.c <= 0.0 {
            return;
        }
        let (cx, cy) = world.apply(w * 0.5, h * 0.5);
        let s = if axis {
            world.d.max(0.0)
        } else {
            sqrtf(world.c * world.c + world.d * world.d)
        };
        let outer = (w.min(h) * 0.5) * s;
        let width = (r.arc_width * s).min(outer);
        if outer <= 0.0 || width <= 0.0 {
            return;
        }
        let rmid = outer - width * 0.5;
        let half = width * 0.5;
        // Ring test in squared space (|d - rmid| <= half without the sqrt).
        let ring_in = (rmid - half).max(0.0);
        let ring_in2 = ring_in * ring_in;
        let ring_out = rmid + half;
        let ring_out2 = ring_out * ring_out;
        let sweep = clampf(r.arc_sweep, -360.0, 360.0);
        let (a0, asweep) = if sweep < 0.0 {
            (r.arc_start + sweep, -sweep)
        } else {
            (r.arc_start, sweep)
        };
        let full = asweep >= 360.0;
        let major = asweep > 180.0;
        // 0 deg = 12 o'clock, clockwise positive. Under a rotated world the
        // local direction goes through the world's linear part and is
        // renormalized, so the caps stay on the ring; det > 0 keeps the
        // sweep's orientation, and with it the cross-product tests below.
        let dir = |deg: f32| {
            let rad = deg * (PI / 180.0);
            let (lx, ly) = (sinf(rad), -cosf(rad));
            if axis {
                return (lx, ly);
            }
            let wx = world.a * lx + world.c * ly;
            let wy = world.b * lx + world.d * ly;
            let len = sqrtf(wx * wx + wy * wy);
            (wx / len, wy / len)
        };
        let (svx, svy) = dir(a0);
        let (evx, evy) = dir(a0 + asweep);
        let cap0 = (cx + svx * rmid, cy + svy * rmid);
        let cap1 = (cx + evx * rmid, cy + evy * rmid);
        let half2 = half * half;

        let x0 = floorf(clampf(cx - outer, clip.x0, clip.x1)) as i32;
        let x1 = ceilf(clampf(cx + outer, clip.x0, clip.x1)) as i32;
        let y0 = floorf(clampf(cy - outer, clip.y0, clip.y1)) as i32;
        let y1 = ceilf(clampf(cy + outer, clip.y0, clip.y1)) as i32;
        if x0 >= x1 || y0 >= y1 {
            return;
        }

        // Precompute the 4 coverage colors once per arc instead of per span flush.
        let cov_colors = [
            0,
            scale_alpha(color, 0.25),
            scale_alpha(color, 0.5),
            scale_alpha(color, 0.75),
            scale_alpha(color, 1.0),
        ];

        // Stack table of open vertical runs `(x, y0, y1, w, color)`: coalesces
        // identical-X, identical-coverage spans on consecutive rows within each
        // 32-row band (skipped on tiny `<= 16`-row micro-arcs where chords change
        // every row).
        let coalesce_vertical = (y1 - y0) > 16;
        let mut open = [(0i32, 0i32, 0i32, 0i32, 0u32); 16];
        let mut open_len = 0usize;
        let emit_open = |dl: &mut DrawList, entry: (i32, i32, i32, i32, u32)| {
            dl.words.push(spec::draw_op::RECT);
            dl.words.push(xy_word(entry.0 as f32, entry.1 as f32));
            dl.words
                .push(wh_word(entry.3 as f32, (entry.2 - entry.1) as f32));
            dl.words.push(entry.4);
        };

        for row in y0..y1 {
            if (row & 31) == 0 && open_len > 0 {
                for &entry in &open[..open_len] {
                    emit_open(dl, entry);
                }
                open_len = 0;
            } else if open_len > 0 {
                let mut keep = 0usize;
                for i in 0..open_len {
                    if open[i].2 == row {
                        open[keep] = open[i];
                        keep += 1;
                    } else {
                        emit_open(dl, open[i]);
                    }
                }
                open_len = keep;
            }
            // Row clamp: only columns whose pixel can touch the OUTER circle
            // matter; narrow active spans (`<= 32` non-hole columns) scan directly,
            // while wide active spans solve circle/ray/cap X-intercept windows
            // and jump uniform spans in O(1).
            let dy = row as f32 + 0.5 - cy;
            let dy2 = dy * dy;
            if dy2 > ring_out2 + ring_out + 1.0 {
                continue;
            }
            let half_span = sqrtf((ring_out2 - dy2).max(0.0)) + 1.0;
            let row_x0 = (floorf(cx - half_span) as i32).max(x0);
            let row_x1 = (ceilf(cx + half_span) as i32).min(x1);
            if row_x0 >= row_x1 {
                continue;
            }
            let hole_span = if dy2 < ring_in2 {
                sqrtf(ring_in2 - dy2) - 1.0
            } else {
                -1.0
            };
            let (hole_x0, hole_x1) = if hole_span > 1.0 {
                ((cx - hole_span) as i32, (cx + hole_span) as i32)
            } else {
                (i32::MAX, i32::MIN)
            };

            let py0 = row as f32 + 0.25;
            let py1 = row as f32 + 0.75;
            let cap0_on_row = !full && {
                let d0 = py0 - cap0.1;
                let d1 = py1 - cap0.1;
                d0 * d0 <= half2 || d1 * d1 <= half2
            };
            let cap1_on_row = !full && {
                let d0 = py0 - cap1.1;
                let d1 = py1 - cap1.1;
                d0 * d0 <= half2 || d1 * d1 <= half2
            };

            let sample_cov = |col: i32| -> u32 {
                if col >= hole_x0 && col < hole_x1 {
                    return 0;
                }
                let px0 = col as f32 + 0.25;
                let px1 = col as f32 + 0.75;
                let mut cov = 0u32;
                for py in [py0, py1] {
                    let sdy = py - cy;
                    let sdy2 = sdy * sdy;
                    for px in [px0, px1] {
                        let sdx = px - cx;
                        let d2 = sdx * sdx + sdy2;
                        let mut hit = false;
                        if d2 >= ring_in2 && d2 <= ring_out2 {
                            hit = full || {
                                let cross_s = svx * sdy - svy * sdx;
                                let cross_e = evx * sdy - evy * sdx;
                                if major {
                                    cross_s >= 0.0 || cross_e <= 0.0
                                } else {
                                    cross_s >= 0.0 && cross_e <= 0.0
                                }
                            };
                        }
                        if !hit && cap0_on_row {
                            let d0x = px - cap0.0;
                            let d0y = py - cap0.1;
                            hit = d0x * d0x + d0y * d0y <= half2;
                        }
                        if !hit && cap1_on_row {
                            let d1x = px - cap1.0;
                            let d1y = py - cap1.1;
                            hit = d1x * d1x + d1y * d1y <= half2;
                        }
                        if hit {
                            cov += 1;
                        }
                    }
                }
                cov
            };

            let mut run_start = row_x0;
            let mut run_cov = 0u32;
            let mut flush = |dl: &mut DrawList, start: i32, end: i32, cov: u32| {
                if cov == 0 || end <= start {
                    return;
                }
                let c = cov_colors[cov as usize];
                if alpha(c) == 0 {
                    return;
                }
                let w = end - start;
                if !coalesce_vertical {
                    dl.words.push(spec::draw_op::RECT);
                    dl.words.push(xy_word(start as f32, row as f32));
                    dl.words.push(wh_word(w as f32, 1.0));
                    dl.words.push(c);
                    return;
                }
                for slot in &mut open[..open_len] {
                    if slot.2 == row && slot.0 == start && slot.3 == w && slot.4 == c {
                        slot.2 = row + 1;
                        return;
                    }
                }
                if open_len == open.len() {
                    emit_open(dl, open[0]);
                    open.copy_within(1..open_len, 0);
                    open_len -= 1;
                }
                open[open_len] = (start, row, row + 1, w, c);
                open_len += 1;
            };

            let hx0 = hole_x0.clamp(row_x0, row_x1);
            let hx1 = hole_x1.clamp(row_x0, row_x1);
            let active_cols = (row_x1 - row_x0) - (hx1 - hx0).max(0);
            if active_cols <= 32 {
                if hx0 < hx1 {
                    for col in row_x0..hx0 {
                        let cov = sample_cov(col);
                        if cov != run_cov {
                            flush(dl, run_start, col, run_cov);
                            run_start = col;
                            run_cov = cov;
                        }
                    }
                    if run_cov != 0 {
                        flush(dl, run_start, hx0, run_cov);
                        run_cov = 0;
                    }
                    run_start = hx1;
                    for col in hx1..row_x1 {
                        let cov = sample_cov(col);
                        if cov != run_cov {
                            flush(dl, run_start, col, run_cov);
                            run_start = col;
                            run_cov = cov;
                        }
                    }
                } else {
                    for col in row_x0..row_x1 {
                        let cov = sample_cov(col);
                        if cov != run_cov {
                            flush(dl, run_start, col, run_cov);
                            run_start = col;
                            run_cov = cov;
                        }
                    }
                }
                flush(dl, run_start, row_x1, run_cov);
                continue;
            }

            // Collect all X-transition windows on this scanline (at most 22).
            let mut wins = [(0i32, 0i32); 22];
            let mut n_wins = 0usize;
            let mut add_win = |a: i32, b: i32| {
                let a = a.max(row_x0);
                let b = b.min(row_x1);
                if a < b {
                    wins[n_wins] = (a, b);
                    n_wins += 1;
                }
            };
            if hole_x0 < hole_x1 {
                add_win(hole_x0 - 1, hole_x0 + 1);
                add_win(hole_x1 - 1, hole_x1 + 1);
            }
            let px_lo = row_x0 as f32;
            let px_hi = row_x1 as f32;
            for py in [py0, py1] {
                let sdy = py - cy;
                let sdy2 = sdy * sdy;
                if sdy2 <= ring_out2 {
                    let dx = sqrtf(ring_out2 - sdy2);
                    add_win(floorf(cx - dx) as i32 - 1, ceilf(cx - dx) as i32 + 2);
                    add_win(floorf(cx + dx) as i32 - 1, ceilf(cx + dx) as i32 + 2);
                }
                if ring_in2 > 0.0 && sdy2 <= ring_in2 {
                    let dx = sqrtf(ring_in2 - sdy2);
                    add_win(floorf(cx - dx) as i32 - 1, ceilf(cx - dx) as i32 + 2);
                    add_win(floorf(cx + dx) as i32 - 1, ceilf(cx + dx) as i32 + 2);
                }
                if !full {
                    for (vx, vy) in [(svx, svy), (evx, evy)] {
                        let c_lo = vx * sdy - vy * (px_lo - cx);
                        let c_hi = vx * sdy - vy * (px_hi - cx);
                        if (c_lo >= 0.0) != (c_hi >= 0.0) || c_lo == 0.0 || c_hi == 0.0 {
                            if vy.abs() <= 1e-4 {
                                add_win(row_x0, row_x1);
                            } else {
                                let rx = cx + (vx * sdy) / vy;
                                add_win(floorf(rx) as i32 - 2, ceilf(rx) as i32 + 3);
                            }
                        }
                    }
                    if cap0_on_row {
                        let cdy = py - cap0.1;
                        let rem = half2 - cdy * cdy;
                        if rem >= 0.0 {
                            let dx = sqrtf(rem);
                            add_win(floorf(cap0.0 - dx) as i32 - 1, ceilf(cap0.0 - dx) as i32 + 2);
                            add_win(floorf(cap0.0 + dx) as i32 - 1, ceilf(cap0.0 + dx) as i32 + 2);
                        }
                    }
                    if cap1_on_row {
                        let cdy = py - cap1.1;
                        let rem = half2 - cdy * cdy;
                        if rem >= 0.0 {
                            let dx = sqrtf(rem);
                            add_win(floorf(cap1.0 - dx) as i32 - 1, ceilf(cap1.0 - dx) as i32 + 2);
                            add_win(floorf(cap1.0 + dx) as i32 - 1, ceilf(cap1.0 + dx) as i32 + 2);
                        }
                    }
                }
            }

            // Sort and coalesce transition windows on stack.
            for i in 1..n_wins {
                let key = wins[i];
                let mut j = i;
                while j > 0 && wins[j - 1].0 > key.0 {
                    wins[j] = wins[j - 1];
                    j -= 1;
                }
                wins[j] = key;
            }
            let mut merged = 0usize;
            for i in 0..n_wins {
                let (a, b) = wins[i];
                if merged > 0 && a <= wins[merged - 1].1 {
                    wins[merged - 1].1 = wins[merged - 1].1.max(b);
                } else {
                    wins[merged] = (a, b);
                    merged += 1;
                }
            }

            let mut col = row_x0;
            for &(w0, w1) in &wins[..merged] {
                if col < w0 {
                    // Uniform span [col, w0): every column has the same 4-sample coverage.
                    let cov = sample_cov(col);
                    if cov != run_cov {
                        flush(dl, run_start, col, run_cov);
                        run_start = col;
                        run_cov = cov;
                    }
                    col = w0;
                }
                while col < w1 {
                    let cov = sample_cov(col);
                    if cov != run_cov {
                        flush(dl, run_start, col, run_cov);
                        run_start = col;
                        run_cov = cov;
                    }
                    col += 1;
                }
            }
            if col < row_x1 {
                let cov = sample_cov(col);
                if cov != run_cov {
                    flush(dl, run_start, col, run_cov);
                    run_start = col;
                    run_cov = cov;
                }
            }
            flush(dl, run_start, row_x1, run_cov);
        }
        for &entry in &open[..open_len] {
            emit_open(dl, entry);
        }
    }

    /// AABB (intersected with the screen) of a local rect under `world`.
    fn world_aabb(&self, world: &Affine, w: f32, h: f32) -> Clip {
        world_aabb_of(self.screen, world, w, h)
    }

    /// Emit a solid/gradient local-space rect under `world`: axis-aligned
    /// path (RECT/GRAD_RECT, clipped with color re-interpolation) or the
    /// rotated path (Sutherland-Hodgman -> TRI ops).
    #[allow(clippy::too_many_arguments)]
    fn emit_box(
        &self,
        dl: &mut DrawList,
        world: &Affine,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        fill: Fill,
        clip: &Clip,
    ) {
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        // Draw a three-stop gradient as two ordinary two-stop boxes. This
        // preserves the backend DrawList contract: every backend still sees
        // GRAD_RECT/TRI, while clipping and rotated painter order remain in
        // the core that resolved the Tailwind style.
        if let Fill::Grad {
            from,
            via: Some((middle, position)),
            to,
            dir,
        } = fill
        {
            let position = clampf(position, 0.0, 1.0);
            if position > 0.0 && position < 1.0 {
                let first = Fill::Grad {
                    from,
                    via: None,
                    to: middle,
                    dir,
                };
                let second = Fill::Grad {
                    from: middle,
                    via: None,
                    to,
                    dir,
                };
                if dir == spec::GradDir::ToRight as u32 {
                    let split = x0 + (x1 - x0) * position;
                    self.emit_box(dl, world, x0, y0, split, y1, first, clip);
                    self.emit_box(dl, world, split, y0, x1, y1, second, clip);
                } else if dir == spec::GradDir::ToLeft as u32 {
                    let split = x1 - (x1 - x0) * position;
                    self.emit_box(dl, world, split, y0, x1, y1, first, clip);
                    self.emit_box(dl, world, x0, y0, split, y1, second, clip);
                } else if dir == spec::GradDir::ToTop as u32 {
                    let split = y1 - (y1 - y0) * position;
                    self.emit_box(dl, world, x0, split, x1, y1, first, clip);
                    self.emit_box(dl, world, x0, y0, x1, split, second, clip);
                } else {
                    let split = y0 + (y1 - y0) * position;
                    self.emit_box(dl, world, x0, y0, x1, split, first, clip);
                    self.emit_box(dl, world, x0, split, x1, y1, second, clip);
                }
                return;
            }
        }
        if world.is_axis_aligned() {
            let (sx0, sy0) = world.apply(x0, y0);
            let (sx1, sy1) = world.apply(x1, y1);
            let c = Clip {
                x0: sx0.max(clip.x0),
                y0: sy0.max(clip.y0),
                x1: sx1.min(clip.x1),
                y1: sy1.min(clip.y1),
            };
            if c.is_empty() || roundf(c.x1 - c.x0) <= 0.0 || roundf(c.y1 - c.y0) <= 0.0 {
                return;
            }
            match fill {
                Fill::Flat(color) => {
                    dl.words.extend_from_slice(&[
                        spec::draw_op::RECT,
                        xy_word(c.x0, c.y0),
                        wh_word(c.x1 - c.x0, c.y1 - c.y0),
                        color,
                    ]);
                }
                Fill::Grad { from, to, dir, .. }
                    if dl.stable_motion_paint && clipped_inside_i16(sx0, sy0, sx1, sy1, &c) =>
                {
                    dl.words.extend_from_slice(&[
                        spec::draw_op::SCISSOR,
                        xy_word(clip.x0, clip.y0),
                        wh_word(clip.x1 - clip.x0, clip.y1 - clip.y0),
                        spec::draw_op::GRAD_RECT,
                        xy_word(sx0, sy0),
                        wh_word(sx1 - sx0, sy1 - sy0),
                        from,
                        to,
                        dir,
                        spec::draw_op::SCISSOR_POP,
                    ]);
                }
                Fill::Grad { from, to, dir, .. } => {
                    // Re-interpolate the endpoint colors over the clipped
                    // span so the visible slice keeps the exact gradient.
                    let (f0, f1) = if dir == spec::GradDir::ToLeft as u32
                        || dir == spec::GradDir::ToRight as u32
                    {
                        let w = sx1 - sx0;
                        ((c.x0 - sx0) / w, (c.x1 - sx0) / w)
                    } else {
                        let h = sy1 - sy0;
                        ((c.y0 - sy0) / h, (c.y1 - sy0) / h)
                    };
                    // ToTop/ToLeft run against the +axis: fraction measured
                    // from the far edge.
                    let (gf, gt) = if dir == spec::GradDir::ToTop as u32
                        || dir == spec::GradDir::ToLeft as u32
                    {
                        (lerp_color(to, from, f0), lerp_color(to, from, f1))
                    } else {
                        (lerp_color(from, to, f0), lerp_color(from, to, f1))
                    };
                    // Store colors back in "from/to along dir" order.
                    let (out_from, out_to) = if dir == spec::GradDir::ToTop as u32
                        || dir == spec::GradDir::ToLeft as u32
                    {
                        (gt, gf)
                    } else {
                        (gf, gt)
                    };
                    dl.words.extend_from_slice(&[
                        spec::draw_op::GRAD_RECT,
                        xy_word(c.x0, c.y0),
                        wh_word(c.x1 - c.x0, c.y1 - c.y0),
                        out_from,
                        out_to,
                        dir,
                    ]);
                }
            }
        } else {
            // Rotated: transform corners, Sutherland-Hodgman clip, fan into
            // TRI ops (gouraud carries any gradient through the clip).
            let corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)];
            let poly: [ClipVert; 4] = core::array::from_fn(|i| {
                let (sx, sy) = world.apply(corners[i].0, corners[i].1);
                ClipVert {
                    x: sx,
                    y: sy,
                    color: unpack(corner_color(&fill, i)),
                    u: 0.0,
                    v: 0.0,
                }
            });
            clip_fan(&poly, clip, |a, b, c| {
                emit_tri(dl, a, b, c, clip, self.screen)
            });
        }
    }

    /// DevTools highlight overlay (docs/DEVTOOLS.md): translucent fill + 2 px
    /// edges over the inspected node's world AABB. Appended after the whole
    /// walk, so it renders on top and outside any scissor.
    fn emit_highlight(&self, dl: &mut DrawList, c: &Clip) {
        let vp = Clip::viewport(self.screen);
        const FILL: u32 = 0x4DF5B04B; // #4bb0f5 at ~30% alpha (ABGR)
        const EDGE: u32 = 0xFFF5B04B; // #4bb0f5 solid
        const T: f32 = 2.0;
        self.emit_screen_rect(dl, c.x0, c.y0, c.x1, c.y1, Fill::Flat(FILL), &vp);
        self.emit_screen_rect(
            dl,
            c.x0 - T,
            c.y0 - T,
            c.x1 + T,
            c.y0,
            Fill::Flat(EDGE),
            &vp,
        );
        self.emit_screen_rect(
            dl,
            c.x0 - T,
            c.y1,
            c.x1 + T,
            c.y1 + T,
            Fill::Flat(EDGE),
            &vp,
        );
        self.emit_screen_rect(dl, c.x0 - T, c.y0, c.x0, c.y1, Fill::Flat(EDGE), &vp);
        self.emit_screen_rect(dl, c.x1, c.y0, c.x1 + T, c.y1, Fill::Flat(EDGE), &vp);
    }

    /// Screen-space flat/grad rect helper (already-transformed coords).
    #[allow(clippy::too_many_arguments)]
    fn emit_screen_rect(
        &self,
        dl: &mut DrawList,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        fill: Fill,
        clip: &Clip,
    ) {
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        self.emit_box(dl, &Affine::IDENTITY, x0, y0, x1, y1, fill, clip);
    }

    /// One rounded-corner sprite: an r x r quadrant of the baked disc,
    /// clipped, with UVs re-interpolated over the visible part.
    #[allow(clippy::too_many_arguments)]
    fn emit_corner_quad(
        &mut self,
        dl: &mut DrawList,
        tex: u32,
        x: f32,
        y: f32,
        r: f32,
        u0: f32,
        v0: f32,
        du: f32,
        color: u32,
        clip: &Clip,
    ) {
        if !crate::touch_texture(&self.textures[..], tex, self.frame) {
            return;
        }
        let c = Clip {
            x0: x.max(clip.x0),
            y0: y.max(clip.y0),
            x1: (x + r).min(clip.x1),
            y1: (y + r).min(clip.y1),
        };
        if c.is_empty() || roundf(c.x1 - c.x0) <= 0.0 || roundf(c.y1 - c.y0) <= 0.0 {
            return;
        }
        let cu0 = u0 + (c.x0 - x) / r * du;
        let cu1 = u0 + (c.x1 - x) / r * du;
        let cv0 = v0 + (c.y0 - y) / r * du;
        let cv1 = v0 + (c.y1 - y) / r * du;
        dl.words.extend_from_slice(&[
            spec::draw_op::TEX_QUAD,
            tex,
            xy_word(c.x0, c.y0),
            wh_word(c.x1 - c.x0, c.y1 - c.y0),
            cu0.to_bits(),
            cv0.to_bits(),
            cu1.to_bits(),
            cv1.to_bits(),
            color,
        ]);
        self.record_texture(tex);
    }

    fn rounded_interval_at_row(
        &self,
        sx0: f32,
        sy0: f32,
        sx1: f32,
        sy1: f32,
        radius: f32,
        row_y: f32,
    ) -> Option<(f32, f32)> {
        if sx1 <= sx0 || sy1 <= sy0 || row_y < sy0 || row_y > sy1 {
            return None;
        }
        let w = sx1 - sx0;
        let h = sy1 - sy0;
        let r = radius.min(w * 0.5).min(h * 0.5);
        if r <= 0.5 {
            return Some((sx0, sx1));
        }
        let rr = r * r;
        let inset = if row_y < sy0 + r {
            let dy = sy0 + r - row_y;
            r - sqrtf((rr - dy * dy).max(0.0))
        } else if row_y > sy1 - r {
            let dy = row_y - (sy1 - r);
            r - sqrtf((rr - dy * dy).max(0.0))
        } else {
            0.0
        };
        Some((sx0 + inset, sx1 - inset))
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_fractional_span(
        &self,
        dl: &mut DrawList,
        fill: &Fill,
        sx0: f32,
        sy0: f32,
        sx1: f32,
        sy1: f32,
        py: i32,
        h: i32,
        span_x0: f32,
        span_x1: f32,
        clip_x0: i32,
        clip_x1: i32,
        y_coverage: u32,
    ) {
        if y_coverage == 0 || span_x1 <= span_x0 {
            return;
        }
        let span_x0 = span_x0.max(clip_x0 as f32);
        let span_x1 = span_x1.min(clip_x1 as f32);
        if span_x1 <= span_x0 {
            return;
        }

        let left_edge = floorf(span_x0) as i32;
        let full_start = ceilf(span_x0) as i32;
        let full_end = floorf(span_x1) as i32;
        let right_edge = ceilf(span_x1) as i32;

        let mut emitted_left_edge = false;
        if left_edge < full_start && left_edge >= clip_x0 && left_edge < clip_x1 {
            let x_coverage = pixel_interval_coverage(left_edge, span_x0, span_x1);
            self.emit_rounded_span(
                dl,
                fill,
                sx0,
                sy0,
                sx1,
                sy1,
                py,
                h,
                left_edge,
                left_edge + 1,
                coverage_mul(x_coverage, y_coverage),
            );
            emitted_left_edge = true;
        }

        self.emit_rounded_span(
            dl,
            fill,
            sx0,
            sy0,
            sx1,
            sy1,
            py,
            h,
            full_start.max(clip_x0),
            full_end.min(clip_x1),
            y_coverage,
        );

        if full_end < right_edge
            && full_end >= clip_x0
            && full_end < clip_x1
            && !(emitted_left_edge && full_end == left_edge)
        {
            let x_coverage = pixel_interval_coverage(full_end, span_x0, span_x1);
            self.emit_rounded_span(
                dl,
                fill,
                sx0,
                sy0,
                sx1,
                sy1,
                py,
                h,
                full_end,
                full_end + 1,
                coverage_mul(x_coverage, y_coverage),
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_rounded_span(
        &self,
        dl: &mut DrawList,
        fill: &Fill,
        sx0: f32,
        sy0: f32,
        sx1: f32,
        sy1: f32,
        py: i32,
        h: i32,
        x0: i32,
        x1: i32,
        coverage: u32,
    ) {
        if coverage == 0 || h <= 0 || x1 <= x0 {
            return;
        }
        // The straight middle of a vertical rounded gradient is one clipped
        // gradient, not one solid rectangle per scanline. Keep the fractional
        // side coverage and global stops; curved rows still use solid spans.
        if h > 1 && vertical_gradient(fill) {
            if let Fill::Grad { from, via, to, dir } = *fill {
                let scaled = Fill::Grad {
                    from: scale_alpha_coverage(from, coverage),
                    via: via
                        .map(|(color, position)| (scale_alpha_coverage(color, coverage), position)),
                    to: scale_alpha_coverage(to, coverage),
                    dir,
                };
                let clip = Clip {
                    x0: x0 as f32,
                    y0: py as f32,
                    x1: x1 as f32,
                    y1: (py + h) as f32,
                };
                self.emit_screen_rect(dl, x0 as f32, sy0, x1 as f32, sy1, scaled, &clip);
                return;
            }
        }
        let max_run = gradient_run_limit(fill);
        let mut x = x0;
        while x < x1 {
            let next = (x + max_run).min(x1);
            let color = fill_color_at(fill, sx0, sy0, sx1, sy1, x, py, next, coverage);
            if alpha(color) > 0 {
                dl.words.push(spec::draw_op::RECT);
                dl.words.push(xy_word(x as f32, py as f32));
                dl.words.push(wh_word((next - x) as f32, h as f32));
                dl.words.push(color);
            }
            x = next;
        }
    }

    fn border_texture(
        &mut self,
        width: f32,
        height: f32,
        radius: f32,
        border: f32,
    ) -> Option<(u32, u32, u32)> {
        // Cache small, stable local shapes, so a parent scale reuses the same
        // mask. Animated dimensions or stroke widths cannot grow residency
        // past sixteen 128x128 masks (1 MiB); overflow uses analytic spans.
        if width != roundf(width)
            || height != roundf(height)
            || width < 1.0
            || height < 1.0
            || width > 64.0
            || height > 64.0
        {
            return None;
        }
        let density = self.raster_density;
        let w = width as u32 * density;
        let h = height as u32 * density;
        let tw = pow2_at_least(w);
        let th = pow2_at_least(h);
        if tw > 128 || th > 128 {
            return None;
        }
        let key = [
            width as u32,
            height as u32,
            radius.to_bits(),
            border.to_bits(),
        ];
        if let Some(&(_, handle)) = self.paint_cache.borders.iter().find(|(k, _)| *k == key) {
            if crate::tex_resolve(self.textures, handle).is_some() {
                return Some((handle as u32, tw, th));
            }
            self.paint_cache.borders.retain(|(k, _)| *k != key);
        }
        if self.paint_cache.borders.len() >= 16 {
            return None;
        }
        let r = radius * density as f32;
        let bw = border * density as f32;
        let byte_len = (tw * th) as usize;
        let mut data = Vec::new();
        data.try_reserve_exact(byte_len.div_ceil(16)).ok()?;
        data.resize(byte_len.div_ceil(16), 0u128);
        let pixels =
            unsafe { core::slice::from_raw_parts_mut(data.as_mut_ptr() as *mut u8, byte_len) };
        for y in 0..h {
            let row = y as f32 + 0.5;
            let Some((left, right)) =
                self.rounded_interval_at_row(0.0, 0.0, w as f32, h as f32, r, row)
            else {
                continue;
            };
            let inner = if pixel_interval_coverage(y as i32, bw, h as f32 - bw) > 0 {
                self.rounded_interval_at_row(
                    bw,
                    bw,
                    w as f32 - bw,
                    h as f32 - bw,
                    (r - bw).max(0.0),
                    clampf(row, bw, h as f32 - bw),
                )
            } else {
                None
            };
            for x in 0..w {
                let alpha = if let Some((il, ir)) = inner {
                    pixel_interval_coverage(x as i32, left, il.min(right))
                        + pixel_interval_coverage(x as i32, ir.max(left), right)
                } else {
                    pixel_interval_coverage(x as i32, left, right)
                };
                pixels[(y * tw + x) as usize] = alpha.min(255) as u8;
            }
        }
        let handle = crate::tex_alloc(
            self.textures,
            self.tex_free,
            crate::Texture {
                data: core::cell::OnceCell::from(data),
                source: None,
                used: core::cell::Cell::new(0),
                byte_len,
                w: tw,
                h: th,
                format: spec::tex_format::INDEXED8,
                palette: Some(crate::TexturePalette::Mask),
                linear: true,
                revision: 0,
            },
        );
        if handle < 0 {
            return None;
        }
        self.paint_cache.borders.push((key, handle));
        Some((handle as u32, tw, th))
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_rounded_border(
        &mut self,
        dl: &mut DrawList,
        world: &Affine,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        radius: f32,
        border_width: f32,
        fill: Fill,
        clip: &Clip,
    ) {
        if radius <= 0.0 || border_width <= 0.0 || !world.is_axis_aligned() {
            let bwx = border_width.min((x1 - x0) * 0.5);
            let bwy = border_width.min((y1 - y0) * 0.5);
            self.emit_box(dl, world, x0, y0, x1, y0 + bwy, fill, clip);
            self.emit_box(dl, world, x0, y1 - bwy, x1, y1, fill, clip);
            self.emit_box(dl, world, x0, y0 + bwy, x0 + bwx, y1 - bwy, fill, clip);
            self.emit_box(dl, world, x1 - bwx, y0 + bwy, x1, y1 - bwy, fill, clip);
            return;
        }

        let (sx0, sy0) = world.apply(x0, y0);
        let (sx1, sy1) = world.apply(x1, y1);
        if sx1 <= sx0 || sy1 <= sy0 {
            return;
        }
        // Reject covered primitives before mask lookup/allocation. Preserve
        // a pixel for the rounded path's quantized antialiased fringe.
        if sx1 + 1.0 <= clip.x0
            || sx0 - 1.0 >= clip.x1
            || sy1 + 1.0 <= clip.y0
            || sy0 - 1.0 >= clip.y1
        {
            return;
        }
        let w = sx1 - sx0;
        let h = sy1 - sy0;
        let scale_y = world.d.max(0.0);
        let bw = (border_width * scale_y).min(w * 0.5).min(h * 0.5);
        let r = (radius * scale_y).min(w * 0.5).min(h * 0.5);
        if bw <= 0.0 || r <= 0.5 {
            let local_bw = if scale_y > 0.0 {
                bw / scale_y
            } else {
                border_width
            };
            let bwx = local_bw.min((x1 - x0) * 0.5);
            let bwy = local_bw.min((y1 - y0) * 0.5);
            self.emit_box(dl, world, x0, y0, x1, y0 + bwy, fill, clip);
            self.emit_box(dl, world, x0, y1 - bwy, x1, y1, fill, clip);
            self.emit_box(dl, world, x0, y0 + bwy, x0 + bwx, y1 - bwy, fill, clip);
            self.emit_box(dl, world, x1 - bwx, y0 + bwy, x1, y1 - bwy, fill, clip);
            return;
        }

        if world.a == world.d {
            if let Fill::Flat(color) = fill {
                let local_w = x1 - x0;
                let local_h = y1 - y0;
                let local_r = radius.min(local_w * 0.5).min(local_h * 0.5);
                let local_bw = border_width.min(local_w * 0.5).min(local_h * 0.5);
                if let Some((texture, tw, th)) =
                    self.border_texture(local_w, local_h, local_r, local_bw)
                {
                    let before = dl.words.len();
                    self.emit_tex_quad(
                        dl,
                        &world.then(&Affine::translate(x0, y0)),
                        local_w,
                        local_h,
                        texture,
                        1.0,
                        clip,
                        0.0,
                        0.0,
                        local_w * self.raster_density as f32 / tw as f32,
                        local_h * self.raster_density as f32 / th as f32,
                    );
                    if dl.words.len() > before {
                        *dl.words.last_mut().unwrap() = color;
                    }
                    return;
                }
            }
        }

        let ix0 = floorf(sx0).max(floorf(clip.x0)).max(0.0) as i32;
        let iy0 = floorf(sy0).max(floorf(clip.y0)).max(0.0) as i32;
        let ix1 = ceilf(sx1).min(ceilf(clip.x1)).min(self.screen.0) as i32;
        let iy1 = ceilf(sy1).min(ceilf(clip.y1)).min(self.screen.1) as i32;
        if ix1 <= ix0 || iy1 <= iy0 {
            return;
        }

        let inner_sx0 = sx0 + bw;
        let inner_sy0 = sy0 + bw;
        let inner_sx1 = sx1 - bw;
        let inner_sy1 = sy1 - bw;
        let inner_r = (r - bw).max(0.0);
        let has_inner = inner_sx1 > inner_sx0 && inner_sy1 > inner_sy0;

        let emit_border_rows = |dl: &mut DrawList, y_start: i32, y_end: i32| {
            for py in y_start..y_end {
                let y_coverage = pixel_interval_coverage(py, sy0, sy1);
                if y_coverage == 0 {
                    continue;
                }
                let row_y = clampf(py as f32 + 0.5, sy0, sy1);
                let Some((outer_x0, outer_x1)) =
                    self.rounded_interval_at_row(sx0, sy0, sx1, sy1, r, row_y)
                else {
                    continue;
                };

                let inner =
                    if has_inner && pixel_interval_coverage(py, inner_sy0, inner_sy1) > 0 {
                        let inner_row_y = clampf(py as f32 + 0.5, inner_sy0, inner_sy1);
                        self.rounded_interval_at_row(
                            inner_sx0,
                            inner_sy0,
                            inner_sx1,
                            inner_sy1,
                            inner_r,
                            inner_row_y,
                        )
                    } else {
                        None
                    };

                if let Some((inner_x0, inner_x1)) = inner {
                    self.emit_fractional_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        py,
                        1,
                        outer_x0,
                        inner_x0.min(outer_x1),
                        ix0,
                        ix1,
                        y_coverage,
                    );
                    self.emit_fractional_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        py,
                        1,
                        inner_x1.max(outer_x0),
                        outer_x1,
                        ix0,
                        ix1,
                        y_coverage,
                    );
                } else {
                    self.emit_fractional_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        py,
                        1,
                        outer_x0,
                        outer_x1,
                        ix0,
                        ix1,
                        y_coverage,
                    );
                }
            }
        };

        if !vertical_gradient(&fill) {
            let (straight_top, straight_bot) = if has_inner {
                let inner_r_eff = inner_r
                    .min((inner_sx1 - inner_sx0) * 0.5)
                    .min((inner_sy1 - inner_sy0) * 0.5);
                (
                    (sy0 + r).max(inner_sy0 + inner_r_eff),
                    (sy1 - r).min(inner_sy1 - inner_r_eff),
                )
            } else {
                (sy0 + r, sy1 - r)
            };
            let mid_y0 = (ceilf(straight_top) as i32).max(iy0).min(iy1);
            let mid_y1 = (floorf(straight_bot) as i32).max(iy0).min(iy1);
            if mid_y1 > mid_y0 {
                emit_border_rows(dl, iy0, mid_y0);
                let mid_h = mid_y1 - mid_y0;
                if has_inner {
                    self.emit_fractional_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        mid_y0,
                        mid_h,
                        sx0,
                        inner_sx0.min(sx1),
                        ix0,
                        ix1,
                        255,
                    );
                    self.emit_fractional_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        mid_y0,
                        mid_h,
                        inner_sx1.max(sx0),
                        sx1,
                        ix0,
                        ix1,
                        255,
                    );
                } else {
                    self.emit_fractional_span(
                        dl, &fill, sx0, sy0, sx1, sy1, mid_y0, mid_h, sx0, sx1, ix0, ix1, 255,
                    );
                }
                emit_border_rows(dl, mid_y1, iy1);
                return;
            }
        }

        emit_border_rows(dl, iy0, iy1);
    }

    /// Scanline-fill a convex screen-space polygon as AA RECT spans.
    /// Used for rotated rounded boxes (the GPU/software backends both render
    /// RECTs; this keeps corners visible instead of degrading to a square).
    fn emit_rotated_flat_polygon(
        &self,
        dl: &mut DrawList,
        pts: &[(f32, f32)],
        color: u32,
        clip: &Clip,
    ) {
        if pts.len() < 3 {
            return;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
        for &(x, y) in pts {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
        if max_x <= min_x || max_y <= min_y {
            return;
        }
        let clip_x0 = floorf(clip.x0) as i32;
        let clip_x1 = ceilf(clip.x1) as i32;
        let iy0 = floorf(min_y).max(floorf(clip.y0)).max(0.0) as i32;
        let iy1 = ceilf(max_y).min(ceilf(clip.y1)).min(self.screen.1) as i32;
        if iy1 <= iy0 {
            return;
        }
        for py in iy0..iy1 {
            let y = py as f32 + 0.5;
            let mut xs = [0.0f32; 32];
            let mut n = 0usize;
            for i in 0..pts.len() {
                let (ax, ay) = pts[i];
                let (bx, by) = pts[(i + 1) % pts.len()];
                if (ay <= y && y < by) || (by <= y && y < ay) {
                    if n < xs.len() {
                        xs[n] = ax + (y - ay) * (bx - ax) / (by - ay);
                        n += 1;
                    }
                }
            }
            if n >= 2 {
                let mut lo = xs[0];
                let mut hi = xs[0];
                for &x in &xs[1..n] {
                    lo = lo.min(x);
                    hi = hi.max(x);
                }
                let y_coverage = pixel_interval_coverage(py, min_y, max_y);
                self.emit_fractional_span(
                    dl,
                    &Fill::Flat(color),
                    min_x,
                    min_y,
                    max_x,
                    max_y,
                    py,
                    1,
                    lo,
                    hi,
                    clip_x0,
                    clip_x1,
                    y_coverage,
                );
            }
        }
    }

    fn emit_rotated_rounded_box(
        &self,
        dl: &mut DrawList,
        world: &Affine,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        radius: f32,
        color: u32,
        clip: &Clip,
    ) {
        let w = x1 - x0;
        let h = y1 - y0;
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let r = radius.min(w * 0.5).min(h * 0.5);
        if r <= 0.0 {
            self.emit_box(dl, world, x0, y0, x1, y1, Fill::Flat(color), clip);
            return;
        }

        let mut screen = [(0.0f32, 0.0f32); 20];
        let mut count = 0usize;
        let mut push = |lx: f32, ly: f32| {
            screen[count] = world.apply(lx, ly);
            count += 1;
        };
        let steps = 4usize;
        let arc = |cx: f32, cy: f32, a0: f32, a1: f32, push: &mut dyn FnMut(f32, f32)| {
            for i in 1..steps {
                let t = i as f32 / steps as f32;
                let a = (a0 + (a1 - a0) * t) * (PI / 180.0);
                push(cx + r * cosf(a), cy + r * sinf(a));
            }
        };

        push(x0 + r, y0);
        push(x1 - r, y0);
        arc(x1 - r, y0 + r, -90.0, 0.0, &mut push);
        push(x1, y0 + r);
        push(x1, y1 - r);
        arc(x1 - r, y1 - r, 0.0, 90.0, &mut push);
        push(x1 - r, y1);
        push(x0 + r, y1);
        arc(x0 + r, y1 - r, 90.0, 180.0, &mut push);
        push(x0, y1 - r);
        push(x0, y0 + r);
        arc(x0 + r, y0 + r, 180.0, 270.0, &mut push);

        self.emit_rotated_flat_polygon(dl, &screen[..count], color, clip);
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_rounded_box(
        &mut self,
        dl: &mut DrawList,
        world: &Affine,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        radius: f32,
        fill: Fill,
        clip: &Clip,
    ) {
        if radius <= 0.0 {
            self.emit_box(dl, world, x0, y0, x1, y1, fill, clip);
            return;
        }
        if !world.is_axis_aligned() {
            if let Fill::Flat(color) = fill {
                self.emit_rotated_rounded_box(dl, world, x0, y0, x1, y1, radius, color, clip);
                return;
            }
            self.emit_box(dl, world, x0, y0, x1, y1, fill, clip);
            return;
        }
        let (sx0, sy0) = world.apply(x0, y0);
        let (sx1, sy1) = world.apply(x1, y1);
        if sx1 <= sx0 || sy1 <= sy0 {
            return;
        }
        // Keep a one-pixel fringe for quantized rounded coverage.
        if sx1 + 1.0 <= clip.x0
            || sx0 - 1.0 >= clip.x1
            || sy1 + 1.0 <= clip.y0
            || sy0 - 1.0 >= clip.y1
        {
            return;
        }
        let w = sx1 - sx0;
        let h = sy1 - sy0;
        let scale_y = world.d.max(0.0);
        let r = (radius * scale_y).min(w * 0.5).min(h * 0.5);
        if r <= 0.5 {
            self.emit_box(dl, world, x0, y0, x1, y1, fill, clip);
            return;
        }
        // Flat fills: four baked-disc corner sprites + three rects — O(1)
        // ops per box instead of per-row coverage spans (the spans cost
        // ~7 ms/frame of PSP CPU on rounded-heavy screens). High-density
        // gradients use tinted mask strips below.
        if let Fill::Flat(color) = fill {
            let r_px = roundf(r).max(1.0) as u32;
            // Small radii and large ones that recur are baked
            // (`PaintCache::bakes_disc`); the others take the analytic span
            // path below.
            if self.paint_cache.bakes_disc(r_px, self.raster_density) {
                if let Some((tex, dim)) = disc_texture(
                    self.paint_cache,
                    self.textures,
                    self.tex_free,
                    r_px,
                    self.raster_density,
                ) {
                    // RECT/TEX_QUAD encode integer x/y plus integer width/height.
                    // Quantize the shared outer edges once before splitting the
                    // rounded box; independently rounding each piece's start and
                    // extent leaves 1px gaps when a scale transform makes sx/sy
                    // fractional (for example scale 0.96).
                    let qx0 = roundf(sx0);
                    let qy0 = roundf(sy0);
                    let qx1 = roundf(sx1);
                    let qy1 = roundf(sy1);
                    let rf = (r_px as f32).min((qx1 - qx0) * 0.5).min((qy1 - qy0) * 0.5);
                    let du = (r_px * self.raster_density) as f32 / dim as f32;
                    // One density-scaled corner quadrant in UV space, drawn
                    // into the same logical `rf` destination geometry.
                    let corners = [
                        (qx0, qy0, 0.0, 0.0),         // TL quadrant
                        (qx1 - rf, qy0, du, 0.0),     // TR
                        (qx0, qy1 - rf, 0.0, du),     // BL
                        (qx1 - rf, qy1 - rf, du, du), // BR
                    ];
                    for &(cx, cy, u0, v0) in corners.iter() {
                        self.emit_corner_quad(dl, tex, cx, cy, rf, u0, v0, du, color, clip);
                    }
                    let mid = Fill::Flat(color);
                    // middle band (full width) + top/bottom strips between corners
                    self.emit_screen_rect(dl, qx0, qy0 + rf, qx1, qy1 - rf, mid, clip);
                    self.emit_screen_rect(dl, qx0 + rf, qy0, qx1 - rf, qy0 + rf, mid, clip);
                    self.emit_screen_rect(dl, qx0 + rf, qy1 - rf, qx1 - rf, qy1, mid, clip);
                    return;
                }
                self.unstable_paint = true;
            } else if r_px > DISC_MAX_R
                && r_px
                    .checked_mul(2 * self.raster_density)
                    .is_some_and(|diameter| diameter <= DISC_LARGE_DIAMETER)
            {
                self.unstable_paint = true;
            }
        }
        // At high raster density, logical-pixel coverage spans magnify the
        // corner staircase. Reuse the density-scaled mask, tinting strips in
        // the gradient's global coordinates. Colour animation shares the same
        // bounded radius cache; neither the wire format nor layout changes.
        let r_px = roundf(r).max(1.0) as u32;
        if self.raster_density > 1 && r_px <= 32 && matches!(fill, Fill::Grad { .. }) {
            let qx0 = roundf(sx0);
            let qy0 = roundf(sy0);
            let qx1 = roundf(sx1);
            let qy1 = roundf(sy1);
            // Integer splits avoid overlapping half-pixel strips on odd sizes.
            let rf = (r_px as f32)
                .min(floorf((qx1 - qx0) * 0.5))
                .min(floorf((qy1 - qy0) * 0.5));
            if rf >= 1.0 {
                if let Some((tex, dim)) = disc_texture(
                    self.paint_cache,
                    self.textures,
                    self.tex_free,
                    r_px,
                    self.raster_density,
                ) {
                    let du = (r_px * self.raster_density) as f32 / dim as f32;
                    let vertical = vertical_gradient(&fill);
                    let (a0, a1) = if vertical {
                        (
                            qy0.max(floorf(clip.y0)).max(0.0),
                            qy1.min(ceilf(clip.y1)).min(self.screen.1),
                        )
                    } else {
                        (
                            qx0.max(floorf(clip.x0)).max(0.0),
                            qx1.min(ceilf(clip.x1)).min(self.screen.0),
                        )
                    };
                    // Group masks into one texture batch. The center uses
                    // clipped full-box gradients: a constant number of quads,
                    // with the same global stops as the corner strips. Only
                    // strips that meet a corner band emit quads, and
                    // neighboring strips of one color share them.
                    let (band0, band1) = if vertical {
                        (qy0 + rf, qy1 - rf)
                    } else {
                        (qx0 + rf, qx1 - rf)
                    };
                    let mut run: Option<(i32, i32, u32)> = None;
                    let strips = (a0 as i32..a1 as i32)
                        .filter(|&a| (a as f32) < band0 || (a + 1) as f32 > band1)
                        .map(|a| {
                            Some((
                                a,
                                fill_color_at(&fill, sx0, sy0, sx1, sy1, a, a, a + 1, 255),
                            ))
                        })
                        .chain(core::iter::once(None));
                    for next in strips {
                        if let (Some((start, end, color)), Some((a, next_color))) = (run, next) {
                            if a == end && next_color == color {
                                run = Some((start, a + 1, color));
                                continue;
                            }
                        }
                        if let Some((start, end, color)) = run {
                            let strip = if vertical {
                                Clip {
                                    x0: clip.x0,
                                    y0: clip.y0.max(start as f32),
                                    x1: clip.x1,
                                    y1: clip.y1.min(end as f32),
                                }
                            } else {
                                Clip {
                                    x0: clip.x0.max(start as f32),
                                    y0: clip.y0,
                                    x1: clip.x1.min(end as f32),
                                    y1: clip.y1,
                                }
                            };
                            // Corners in painter order TL, TR, BL, BR; a strip
                            // meets the leading pair before band0 and the
                            // trailing pair past band1.
                            let corners = [
                                (qx0, qy0, 0.0, 0.0),
                                (qx1 - rf, qy0, du, 0.0),
                                (qx0, qy1 - rf, 0.0, du),
                                (qx1 - rf, qy1 - rf, du, du),
                            ];
                            let (leading, trailing) = ((start as f32) < band0, end as f32 > band1);
                            for (k, &(cx, cy, u, v)) in corners.iter().enumerate() {
                                let first = if vertical { k < 2 } else { k % 2 == 0 };
                                if if first { leading } else { trailing } {
                                    self.emit_corner_quad(
                                        dl, tex, cx, cy, rf, u, v, du, color, &strip,
                                    );
                                }
                            }
                        }
                        run = next.map(|(a, color)| (a, a + 1, color));
                    }
                    for &(x0, y0, x1, y1) in &[
                        (qx0, qy0 + rf, qx1, qy1 - rf),
                        (qx0 + rf, qy0, qx1 - rf, qy0 + rf),
                        (qx0 + rf, qy1 - rf, qx1 - rf, qy1),
                    ] {
                        let center = Clip {
                            x0: x0.max(clip.x0),
                            y0: y0.max(clip.y0),
                            x1: x1.min(clip.x1),
                            y1: y1.min(clip.y1),
                        };
                        self.emit_screen_rect(dl, sx0, sy0, sx1, sy1, fill, &center);
                    }
                    return;
                }
            }
        }
        let ix0 = floorf(sx0).max(floorf(clip.x0)).max(0.0) as i32;
        let iy0 = floorf(sy0).max(floorf(clip.y0)).max(0.0) as i32;
        let ix1 = ceilf(sx1).min(ceilf(clip.x1)).min(self.screen.0) as i32;
        let iy1 = ceilf(sy1).min(ceilf(clip.y1)).min(self.screen.1) as i32;
        if ix1 <= ix0 || iy1 <= iy0 {
            return;
        }
        let rr = r * r;
        let mid_y0 = (ceilf(sy0 + r) as i32).max(iy0).min(iy1);
        let mid_y1 = (floorf(sy1 - r) as i32).max(iy0).min(iy1);
        if mid_y1 > mid_y0 {
            let span_x0 = sx0.max(ix0 as f32);
            let span_x1 = sx1.min(ix1 as f32);
            if span_x1 > span_x0 {
                let left_edge = floorf(span_x0) as i32;
                let full_start = ceilf(span_x0) as i32;
                let full_end = floorf(span_x1) as i32;
                let right_edge = ceilf(span_x1) as i32;
                let h = mid_y1 - mid_y0;
                let mut emitted_left_edge = false;
                if left_edge < full_start && left_edge >= ix0 && left_edge < ix1 {
                    let x_coverage = pixel_interval_coverage(left_edge, span_x0, span_x1);
                    self.emit_rounded_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        mid_y0,
                        h,
                        left_edge,
                        left_edge + 1,
                        x_coverage,
                    );
                    emitted_left_edge = true;
                }
                let inner_x0 = full_start.max(ix0);
                let inner_x1 = full_end.min(ix1);
                self.emit_rounded_span(
                    dl, &fill, sx0, sy0, sx1, sy1, mid_y0, h, inner_x0, inner_x1, 255,
                );
                if full_end < right_edge
                    && full_end >= ix0
                    && full_end < ix1
                    && !(emitted_left_edge && full_end == left_edge)
                {
                    let x_coverage = pixel_interval_coverage(full_end, span_x0, span_x1);
                    self.emit_rounded_span(
                        dl,
                        &fill,
                        sx0,
                        sy0,
                        sx1,
                        sy1,
                        mid_y0,
                        h,
                        full_end,
                        full_end + 1,
                        x_coverage,
                    );
                }
            }
        }
        for py in iy0..iy1 {
            if py >= mid_y0 && py < mid_y1 {
                continue;
            }
            let y_coverage = pixel_interval_coverage(py, sy0, sy1);
            if y_coverage == 0 {
                continue;
            }

            let row_y = clampf(py as f32 + 0.5, sy0, sy1);
            let inset = if row_y < sy0 + r {
                let dy = sy0 + r - row_y;
                r - sqrtf((rr - dy * dy).max(0.0))
            } else if row_y > sy1 - r {
                let dy = row_y - (sy1 - r);
                r - sqrtf((rr - dy * dy).max(0.0))
            } else {
                0.0
            };
            let span_x0 = (sx0 + inset).max(ix0 as f32);
            let span_x1 = (sx1 - inset).min(ix1 as f32);
            if span_x1 <= span_x0 {
                continue;
            }

            let left_edge = floorf(span_x0) as i32;
            let full_start = ceilf(span_x0) as i32;
            let full_end = floorf(span_x1) as i32;
            let right_edge = ceilf(span_x1) as i32;

            let mut emitted_left_edge = false;
            if left_edge < full_start && left_edge >= ix0 && left_edge < ix1 {
                let x_coverage = pixel_interval_coverage(left_edge, span_x0, span_x1);
                self.emit_rounded_span(
                    dl,
                    &fill,
                    sx0,
                    sy0,
                    sx1,
                    sy1,
                    py,
                    1,
                    left_edge,
                    left_edge + 1,
                    coverage_mul(x_coverage, y_coverage),
                );
                emitted_left_edge = true;
            }

            let inner_x0 = full_start.max(ix0);
            let inner_x1 = full_end.min(ix1);
            self.emit_rounded_span(
                dl, &fill, sx0, sy0, sx1, sy1, py, 1, inner_x0, inner_x1, y_coverage,
            );

            if full_end < right_edge
                && full_end >= ix0
                && full_end < ix1
                && !(emitted_left_edge && full_end == left_edge)
            {
                let x_coverage = pixel_interval_coverage(full_end, span_x0, span_x1);
                self.emit_rounded_span(
                    dl,
                    &fill,
                    sx0,
                    sy0,
                    sx1,
                    sy1,
                    py,
                    1,
                    full_end,
                    full_end + 1,
                    coverage_mul(x_coverage, y_coverage),
                );
            }
        }
    }

    fn emit_shadow(
        &mut self,
        dl: &mut DrawList,
        world: &Affine,
        w: f32,
        h: f32,
        radius: f32,
        level: u32,
        opacity: f32,
        clip: &Clip,
    ) {
        if !world.is_axis_aligned() {
            return;
        }
        let layers: &[(f32, f32, f32, u32)] = match level {
            1 => &[(0.0, 1.0, 0.0, 22), (0.0, 2.0, 1.0, 10)],
            2 => &[(0.0, 2.0, 1.0, 24), (0.0, 4.0, 2.0, 12), (0.0, 6.0, 3.0, 6)],
            _ => &[(0.0, 2.0, 1.0, 28), (0.0, 5.0, 3.0, 14), (0.0, 9.0, 5.0, 7)],
        };
        for &(dx, dy, spread, alpha) in layers {
            let color = scale_alpha(with_alpha_abgr(0x0000_0000, alpha), opacity);
            self.emit_rounded_box(
                dl,
                world,
                -spread + dx,
                -spread + dy,
                w + spread + dx,
                h + spread + dy,
                radius + spread,
                Fill::Flat(color),
                clip,
            );
        }
    }

    /// Emit an image TEX_QUAD for an axis-aligned world; any other 2D affine
    /// (rotated, skewed, mirrored) emits clipped TEX_TRIs.
    #[allow(clippy::too_many_arguments)]
    fn emit_tex_quad(
        &mut self,
        dl: &mut DrawList,
        world: &Affine,
        w: f32,
        h: f32,
        tex: u32,
        op: f32,
        clip: &Clip,
        fu0: f32,
        fv0: f32,
        fu1: f32,
        fv1: f32,
    ) {
        if !crate::touch_texture(&self.textures[..], tex, self.frame) {
            return;
        }
        if !world.is_axis_aligned() {
            // Rotated image: transform corners with their UVs, clip, fan into
            // TEX_TRIs (affine screen-space sampling).
            let modulate = scale_alpha(0xffff_ffff, op);
            let before = dl.words.len();
            emit_affine_tex(
                dl,
                world,
                [0.0, 0.0, w, h],
                tex,
                modulate,
                clip,
                [fu0, fv0, fu1, fv1],
                self.screen,
            );
            if dl.words.len() > before {
                self.record_texture(tex);
            }
            return;
        }
        let (sx0, sy0) = world.apply(0.0, 0.0);
        let (sx1, sy1) = world.apply(w, h);
        if sx1 <= sx0 || sy1 <= sy0 {
            return;
        }
        let c = Clip {
            x0: sx0.max(clip.x0),
            y0: sy0.max(clip.y0),
            x1: sx1.min(clip.x1),
            y1: sy1.min(clip.y1),
        };
        if c.is_empty() || roundf(c.x1 - c.x0) <= 0.0 || roundf(c.y1 - c.y0) <= 0.0 {
            return;
        }
        // UV re-interpolation over the clipped span, remapped into the frame's
        // atlas sub-rect [fu0,fu1] x [fv0,fv1] (the whole texture for images).
        let du = fu1 - fu0;
        let dv = fv1 - fv0;
        let u0 = fu0 + (c.x0 - sx0) / (sx1 - sx0) * du;
        let u1 = fu0 + (c.x1 - sx0) / (sx1 - sx0) * du;
        let v0 = fv0 + (c.y0 - sy0) / (sy1 - sy0) * dv;
        let v1 = fv0 + (c.y1 - sy0) / (sy1 - sy0) * dv;
        dl.words.push(spec::draw_op::TEX_QUAD);
        dl.words.push(tex);
        dl.words.push(xy_word(c.x0, c.y0));
        dl.words.push(wh_word(c.x1 - c.x0, c.y1 - c.y0));
        dl.words.push(u0.to_bits());
        dl.words.push(v0.to_bits());
        dl.words.push(u1.to_bits());
        dl.words.push(v1.to_bits());
        dl.words.push(scale_alpha(0xffff_ffff, op));
        self.record_texture(tex);
    }

    /// Emit the inline text run of a text element as one GLYPH_RUN.
    #[allow(clippy::too_many_arguments)]
    fn emit_text(
        &mut self,
        dl: &mut DrawList,
        node_slot: u32,
        node: &crate::tree::Node,
        r: &style::Resolved,
        world: &Affine,
        op: f32,
        clip: &Clip,
        box_w: f32,
        in_transform: bool,
    ) {
        let color = scale_alpha(r.text_color, op);
        if alpha(color) == 0 {
            return;
        }
        let slot = r.font_slot as u8;
        let mut run = alloc::string::String::new();
        // paint() gives us the node ref; re-walk its subtree for the run.
        // (node.children ids resolve through self.tree.)
        collect_run_of(self.tree, node, &mut run);
        if self.waiting {
            run.truncate(node.shown.get().prefix(&run));
        }
        if run.is_empty() {
            return;
        }
        // The node's measurement provider was RECORDED at layout time
        // (layout.rs build(): native iff a measurer is installed and the
        // subtree declared no 3D transform). Paint follows the
        // record — a node's painted glyphs always come from the provider
        // that sized its box — but a paint-only transform (rotateX/Y and
        // perspective don't relayout) can leave the record stale in either direction:
        // flag it, and Ui::draw() relayouts and REPAINTS within this same
        // draw, so the frame that leaves is provider-correct. An animation
        // crossing exact identity re-decides twice per cycle. No provider
        // sized a placed node, so nothing is recorded there to follow.
        let desired_native = !self.in_3d && self.fonts.native_active() && !in_transform;
        let native = if node.placed {
            desired_native
        } else {
            node.text_native
        };
        if desired_native != native {
            self.provider_stale = true;
        }
        if r.text_wrap != 0 {
            // Layout measured this run wrapped under the offered width and
            // rounded the widest row up (layout.rs wrapped_size); the solved
            // box can sit up to a px under it after rounding.
            let limit = box_w + 1.0;
            let key = [
                slot as u64,
                self.font_revisions[slot as usize],
                limit.to_bits() as u64,
                native as u64,
                self.fonts.system_epoch(),
            ];
            let wraps = &mut self.paint_cache.wraps;
            let hit = wraps
                .get(&node_slot)
                .filter(|c| c.key == key && c.source == run);
            let rows = match hit {
                Some(cached) => cached.rows.clone(),
                None => {
                    let rows = self.fonts.soft_wrap(native, &run, slot, limit);
                    if wraps.len() >= 512 {
                        wraps.clear();
                    }
                    wraps.insert(
                        node_slot,
                        CachedWrap {
                            key,
                            source: run.clone(),
                            rows: rows.clone(),
                        },
                    );
                    rows
                }
            };
            if let Some(rows) = rows {
                run = rows;
            }
        }
        if let (true, Some(texts)) = (self.capturing, self.texts.as_mut()) {
            let (mut width, mut height) = (box_w, node.layout.h);
            if node.placed && (r.width.is_nan() || r.height.is_nan()) {
                // Its author gave it a place and no size: the run has one.
                let (w, h) = crate::layout::text_size(self.fonts, &run, r, native);
                width = if r.width.is_nan() { w } else { width };
                height = if r.height.is_nan() { h } else { height };
            }
            let mut b = world_aabb_of(self.screen, world, width, height);
            b.x0 = b.x0.max(clip.x0);
            b.y0 = b.y0.max(clip.y0);
            b.x1 = b.x1.min(clip.x1);
            b.y1 = b.y1.min(clip.y1);
            if b.x1 > b.x0 && b.y1 > b.y0 {
                texts.push(TextBox {
                    x: b.x0,
                    y: b.y0,
                    w: b.x1 - b.x0,
                    h: b.y1 - b.y0,
                    text: run.clone(),
                });
            }
        }
        if native {
            self.emit_text_native(dl, run, r, world, color, clip, box_w);
            return;
        }
        let Some(atlas) = self.fonts.atlas(slot) else {
            return;
        };
        let mut scratch = core::mem::take(&mut self.glyph_scratch);
        // Keep the placement map separate while glyph pages may be allocated.
        let mut layouts = core::mem::take(&mut self.paint_cache.layouts);
        let key = [
            slot as u64,
            self.font_revisions[slot as usize],
            r.tracking.to_bits() as u64,
            r.line_height.to_bits() as u64,
            r.text_align as u64,
            box_w.to_bits() as u64,
            self.fonts.system_epoch(),
        ];
        let mut cached = atlas.stream.is_none()
            && layouts
                .get(&node_slot)
                .is_some_and(|entry| entry.key == key && entry.text == run);
        if !cached {
            layouts.remove(&node_slot);
            scratch.clear();
            let misses = self.fonts.misses.get();
            let pending = self.fonts.pending();
            self.fonts.layout_run(
                &run,
                slot,
                r.tracking,
                r.line_height,
                r.text_align,
                box_w,
                &mut scratch,
            );
            if self.fonts.pending() != pending {
                // A glyph is being read from the larger font pack: the text
                // keeps its room and appears whole when it is here. One that
                // grew keeps what it has shown; a group decides for its own.
                self.glyph_scratch = scratch;
                self.paint_cache.layouts = layouts;
                if !self.in_group {
                    self.in_group = true;
                    self.waiting = true;
                    self.emit_text(dl, node_slot, node, r, world, op, clip, box_w, in_transform);
                    self.waiting = false;
                    self.in_group = false;
                }
                return;
            }
            if self.fonts.can_wait() && !self.waiting {
                let mut source = alloc::string::String::new();
                collect_run_of(self.tree, node, &mut source);
                let shown = Shown::of(&source);
                if self.in_group {
                    self.whole.push((node_slot, shown));
                } else {
                    node.shown.set(shown);
                }
            }
            if scratch.len() <= 256 && scratch.capacity() > 256 {
                scratch.shrink_to_fit();
            }
            if atlas.stream.is_none()
                && self.fonts.misses.get() == misses
                && run.capacity() <= 256
                && scratch.capacity() <= 256
            {
                // At most 256 strings (64 KiB) and 16,384 placements (256 KiB),
                // plus entry metadata. Streamed/missing glyphs bypass caching.
                while layouts.len() >= 256
                    || layouts.values().map(|e| e.glyphs.capacity()).sum::<usize>()
                        + scratch.capacity()
                        > 16_384
                {
                    let oldest = *layouts.iter().min_by_key(|(_, e)| e.used).unwrap().0;
                    layouts.remove(&oldest);
                }
                let mut bounds = [
                    f32::INFINITY,
                    f32::INFINITY,
                    f32::NEG_INFINITY,
                    f32::NEG_INFINITY,
                ];
                let system = system_slot(&scratch, slot);
                for source in [Some(slot), system].into_iter().flatten() {
                    let Some(atlas) = self.fonts.atlas(source) else {
                        continue;
                    };
                    for g in scratch.iter().filter(|g| g.slot == source) {
                        bounds[0] = bounds[0].min(g.x);
                        bounds[1] = bounds[1].min(g.y);
                        bounds[2] = bounds[2].max(g.x + atlas.cell_w as f32);
                        bounds[3] = bounds[3].max(g.y + atlas.cell_h as f32);
                    }
                }
                layouts.insert(
                    node_slot,
                    CachedTextLayout {
                        key,
                        text: run,
                        bounds,
                        system,
                        glyphs: core::mem::take(&mut scratch),
                        used: self.frame,
                    },
                );
                cached = true;
            }
        }
        let (glyphs, system) = if cached {
            let entry = layouts.get_mut(&node_slot).unwrap();
            entry.used = self.frame;
            if world.is_axis_aligned() && world.a > 0.0 && world.d > 0.0 {
                let (x0, y0) = world.apply(entry.bounds[0], entry.bounds[1]);
                let (x1, y1) = world.apply(entry.bounds[2], entry.bounds[3]);
                // Include a pixel for the unscaled run's anchor rounding.
                if x1 + 1.0 <= clip.x0
                    || x0 - 1.0 >= clip.x1
                    || y1 + 1.0 <= clip.y0
                    || y0 - 1.0 >= clip.y1
                {
                    self.glyph_scratch = scratch;
                    self.paint_cache.layouts = layouts;
                    return;
                }
            } else if !world.is_axis_aligned() {
                // Screen AABB of the transformed run bounds, widened by a
                // pixel for vertex rounding.
                let b = affine_aabb(world, entry.bounds);
                if b.x1 + 1.0 <= clip.x0
                    || b.x0 - 1.0 >= clip.x1
                    || b.y1 + 1.0 <= clip.y0
                    || b.y0 - 1.0 >= clip.y1
                {
                    self.glyph_scratch = scratch;
                    self.paint_cache.layouts = layouts;
                    return;
                }
            }
            (&entry.glyphs, entry.system)
        } else {
            (&scratch, system_slot(&scratch, slot))
        };
        // The run's own atlas, then the system face: each is a pass over the
        // glyphs it holds.
        for source in [Some(slot), system].into_iter().flatten() {
            self.emit_glyphs(dl, glyphs, source, world, color, clip);
        }
        self.glyph_scratch = scratch;
        self.paint_cache.layouts = layouts;
    }

    /// Emit the glyphs of a placed run that the atlas in `slot` holds.
    fn emit_glyphs(
        &mut self,
        dl: &mut DrawList,
        glyphs: &[crate::text::GlyphPos],
        slot: u8,
        world: &Affine,
        color: u32,
        clip: &Clip,
    ) {
        let Some(atlas) = self.fonts.atlas(slot) else {
            return;
        };
        let (cell_w, cell_h) = (atlas.cell_w as f32, atlas.cell_h as f32);
        let glyphs = glyphs.iter().filter(|g| g.slot == slot);
        let revision = match self.font_revisions.get(slot as usize) {
            Some(revision) => *revision,
            None => self.fonts.system_revision(slot),
        };
        if !world.is_axis_aligned() {
            // Rotated, skewed or mirrored: each cell is a quad on its glyph
            // page with the same UVs as the axis-aligned TEX_QUAD, its
            // corners transformed, clipped and fanned into TEX_TRIs tinted
            // with the run color. The quad stays on the cell: the shared
            // bilinear sampler clamps a sample below the first texel centre
            // of a page toward the second texel, so UVs reaching into the
            // border of a cell on a page edge would sample ink outside the
            // glyph. Cells outside the clip rect are dropped; the rest are
            // clipped to the viewport only, for the reason given for scaled
            // cells below (a cut at a moving inner clip re-rounds the
            // triangle and resamples ink that stays visible).
            let mut page: Option<GlyphSampler> = None;
            let viewport = Clip::viewport(self.screen);
            let glyph_clip = if self.in_3d { clip } else { &viewport };
            for g in glyphs {
                let rect = [g.x, g.y, g.x + cell_w, g.y + cell_h];
                let b = affine_aabb(world, rect);
                if b.x1 <= clip.x0
                    || b.x0 >= clip.x1
                    || b.y1 <= clip.y0
                    || b.y0 >= clip.y1
                    || !atlas.stream_visible(g.codepoint, g.gid)
                {
                    continue;
                }
                if g.gid >= atlas.glyph_count {
                    self.unsettled = true;
                    continue;
                }
                if !page.as_ref().is_some_and(|page| page.contains(g.gid)) {
                    page = glyph_page(
                        self.paint_cache,
                        self.textures,
                        self.tex_free,
                        atlas,
                        revision,
                        g.gid,
                    );
                }
                let Some(page) = page.as_ref() else {
                    continue;
                };
                if !crate::touch_texture(&self.textures[..], page.handle, self.frame) {
                    continue;
                }
                let before = dl.words.len();
                emit_affine_tex(
                    dl,
                    world,
                    rect,
                    page.handle,
                    color,
                    glyph_clip,
                    page.uv(g.gid),
                    self.screen,
                );
                if dl.words.len() > before {
                    self.record_texture(page.handle);
                }
            }
            return;
        }
        if world.a != 1.0 || world.d != 1.0 {
            let mut page: Option<GlyphSampler> = None;
            // The 2D overflow stack already clips pixels with SCISSOR. Keep
            // full glyph endpoints inside the viewport: reconstructing UVs
            // at a moving inner clip changes the rounded quad's sampling,
            // including ink that remains visible to the left of that clip.
            let viewport = Clip::viewport(self.screen);
            let glyph_clip = if self.in_3d { clip } else { &viewport };
            for g in glyphs {
                let (x, y) = world.apply(g.x, g.y);
                if x + cell_w * world.a <= clip.x0
                    || x >= clip.x1
                    || y + cell_h * world.d <= clip.y0
                    || y >= clip.y1
                    || !atlas.stream_visible(g.codepoint, g.gid)
                {
                    continue;
                }
                if g.gid >= atlas.glyph_count {
                    self.unsettled = true;
                    continue;
                }
                if !page.as_ref().is_some_and(|page| page.contains(g.gid)) {
                    page = glyph_page(
                        self.paint_cache,
                        self.textures,
                        self.tex_free,
                        atlas,
                        revision,
                        g.gid,
                    );
                }
                let Some(page) = page.as_ref() else {
                    continue;
                };
                let texture = page.handle;
                let uv = page.uv(g.gid);
                let glyph_world = world.then(&Affine::translate(g.x, g.y));
                let before = dl.words.len();
                self.emit_tex_quad(
                    dl,
                    &glyph_world,
                    cell_w,
                    cell_h,
                    texture,
                    1.0,
                    glyph_clip,
                    uv[0],
                    uv[1],
                    uv[2],
                    uv[3],
                );
                if dl.words.len() > before {
                    *dl.words.last_mut().unwrap() = color;
                }
            }
            return;
        }
        let start = dl.words.len();
        dl.words.push(spec::draw_op::GLYPH_RUN);
        dl.words.push(0); // patched below: slot | count << 16
        dl.words.push(color);
        let mut n: u32 = 0;
        for g in glyphs {
            // Glyph cells stay axis-aligned; only the anchor transforms.
            let (sx, sy) = world.apply(g.x, g.y);
            let (rx, ry) = (roundf(sx), roundf(sy));
            // Coordinate-range invariant: cell top-left must sit in
            // [0,SCREEN]; cells that can't be represented are dropped, and
            // cells fully outside the clip are dropped (backend scissor
            // pixel-clips partial overlap inside overflow-hidden regions).
            if rx < 0.0 || ry < 0.0 || rx > self.screen.0 || ry > self.screen.1 {
                continue;
            }
            if rx + cell_w <= clip.x0 || rx >= clip.x1 || ry + cell_h <= clip.y0 || ry >= clip.y1 {
                continue;
            }
            if n == u16::MAX as u32 {
                break;
            }
            if !atlas.stream_visible(g.codepoint, g.gid) {
                continue;
            }
            dl.words.push(xy_word(rx, ry));
            dl.words.push(g.gid as u32);
            n += 1;
        }
        if n == 0 {
            dl.words.truncate(start);
        } else {
            dl.words[start + 1] = (slot as u32) | (n << 16);
        }
    }

    /// Emit one TEXT_RUN (native text path; format in spec.ts): header words
    /// plus the run string's UTF-8 bytes packed into the stream — the words
    /// alone are the complete pixel truth. The origin is f32 and may sit
    /// off-viewport, so a run not fully inside the clip is bracketed in
    /// SCISSOR/SCISSOR_POP — the one place the core emits a scissor for its
    /// own op rather than for children.
    fn emit_text_native(
        &mut self,
        dl: &mut DrawList,
        run: alloc::string::String,
        r: &style::Resolved,
        world: &Affine,
        color: u32,
        clip: &Clip,
        box_w: f32,
    ) {
        let slot = r.font_slot as u8;
        let (mw, mh) = self
            .fonts
            .measure_run(&run, slot, r.tracking, r.line_height);
        if mw <= 0.0 || mh <= 0.0 {
            return;
        }
        let (ox, oy) = world.apply(0.0, 0.0);
        // Alignment places lines inside box_w, so box_w ∪ measured width
        // bounds every glyph the backend can paint.
        let ext_w = box_w.max(mw);
        // A 2D transform (rotate, scale, skew) travels with the run as its
        // linear part; the bounds are the transformed box's.
        let linear = [world.a, world.b, world.c, world.d];
        let transformed = (linear[0] - 1.0).abs() > 1e-6
            || linear[1].abs() > 1e-6
            || linear[2].abs() > 1e-6
            || (linear[3] - 1.0).abs() > 1e-6;
        let (bx0, by0, bx1, by1) = if transformed {
            let corners = [
                world.apply(0.0, 0.0),
                world.apply(ext_w, 0.0),
                world.apply(ext_w, mh),
                world.apply(0.0, mh),
            ];
            corners.iter().fold(
                (
                    f32::INFINITY,
                    f32::INFINITY,
                    f32::NEG_INFINITY,
                    f32::NEG_INFINITY,
                ),
                |(x0, y0, x1, y1), &(x, y)| (x0.min(x), y0.min(y), x1.max(x), y1.max(y)),
            )
        } else {
            (ox, oy, ox + ext_w, oy + mh)
        };
        if !(bx0.is_finite() && by0.is_finite() && bx1.is_finite() && by1.is_finite()) {
            return;
        }
        if bx1 <= clip.x0 || bx0 >= clip.x1 || by1 <= clip.y0 || by0 >= clip.y1 {
            return;
        }
        let clipped = bx0 < clip.x0 || by0 < clip.y0 || bx1 > clip.x1 || by1 > clip.y1;
        if clipped {
            dl.words.push(spec::draw_op::SCISSOR);
            dl.words.push(xy_word(clip.x0, clip.y0));
            dl.words.push(wh_word(clip.x1 - clip.x0, clip.y1 - clip.y0));
        }
        let bytes = run.as_bytes();
        dl.words.push(if transformed {
            spec::draw_op::TEXT_RUN_XF
        } else {
            spec::draw_op::TEXT_RUN
        });
        dl.words.push((slot as u32) | ((r.text_align as u32) << 8) | (tracking_bits(r.tracking) << 16));
        dl.words.push(ox.to_bits());
        dl.words.push(oy.to_bits());
        dl.words.push(box_w.to_bits());
        dl.words.push(r.line_height.to_bits());
        dl.words.push(color);
        dl.words.push(bytes.len() as u32);
        if transformed {
            dl.words.extend(linear.iter().map(|v| v.to_bits()));
        }
        for chunk in bytes.chunks(4) {
            let mut w = [0u8; 4];
            w[..chunk.len()].copy_from_slice(chunk);
            dl.words.push(u32::from_le_bytes(w));
        }
        if clipped {
            dl.words.push(spec::draw_op::SCISSOR_POP);
        }
    }
}

/// TEXT_RUN's tracking: signed 8.8 fixed-point px in word1 bits 16-31.
fn tracking_bits(tracking: f32) -> u32 {
    let v = tracking * 256.0;
    // round half away from zero (no_std: no f32::round); the cast saturates
    let rounded = if v >= 0.0 { v + 0.5 } else { v - 0.5 };
    (rounded.clamp(-32768.0, 32767.0) as i16 as u16) as u32
}

/// Concatenated inline run of a text element (own text + text-type
/// descendants through text nodes).
fn collect_run_of(tree: &Tree, node: &crate::tree::Node, out: &mut alloc::string::String) {
    out.push_str(&node.text);
    for &cid in &node.children {
        if let Some(cs) = tree.resolve(cid) {
            let child = &tree.slots[cs as usize];
            if child.node_type == spec::NodeType::Text as u8 {
                collect_run_of(tree, child, out);
            }
        }
    }
}

// ---- Sutherland-Hodgman with color interpolation -------------------------------

#[derive(Clone, Copy)]
struct ClipVert {
    x: f32,
    y: f32,
    color: [f32; 4], // r, g, b, a (ABGR channel order irrelevant: symmetric)
    /// Normalized texture coords (only meaningful on TEX_TRI paths; solid
    /// paths carry zeros).
    u: f32,
    v: f32,
}

fn unpack(c: u32) -> [f32; 4] {
    [
        (c & 0xff) as f32,
        ((c >> 8) & 0xff) as f32,
        ((c >> 16) & 0xff) as f32,
        ((c >> 24) & 0xff) as f32,
    ]
}

fn pack(c: [f32; 4]) -> u32 {
    let q = |v: f32| ((clampf(v, 0.0, 255.0) + 0.5) as u32) & 0xff;
    q(c[0]) | (q(c[1]) << 8) | (q(c[2]) << 16) | (q(c[3]) << 24)
}

fn lerp_vert(a: &ClipVert, b: &ClipVert, t: f32) -> ClipVert {
    ClipVert {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        color: [
            a.color[0] + (b.color[0] - a.color[0]) * t,
            a.color[1] + (b.color[1] - a.color[1]) * t,
            a.color[2] + (b.color[2] - a.color[2]) * t,
            a.color[3] + (b.color[3] - a.color[3]) * t,
        ],
        u: a.u + (b.u - a.u) * t,
        v: a.v + (b.v - a.v) * t,
    }
}

/// Emit the local rect `rect` = [x0, y0, x1, y1] under a non-axis-aligned
/// `world` as TEX_TRIs: corners carry `uv` = [u0, v0, u1, v1], the quad is
/// Sutherland-Hodgman-clipped against `clip` with UVs interpolated through
/// the cut, and the result is fanned (2 TEX_TRIs unclipped, at most 6
/// clipped).
#[allow(clippy::too_many_arguments)]
fn emit_affine_tex(
    dl: &mut DrawList,
    world: &Affine,
    rect: [f32; 4],
    tex: u32,
    modulate: u32,
    clip: &Clip,
    uv: [f32; 4],
    screen: (f32, f32),
) {
    let [x0, y0, x1, y1] = rect;
    let [u0, v0, u1, v1] = uv;
    let corners = [
        (x0, y0, u0, v0),
        (x1, y0, u1, v0),
        (x1, y1, u1, v1),
        (x0, y1, u0, v1),
    ];
    let poly: [ClipVert; 4] = core::array::from_fn(|i| {
        let (lx, ly, u, v) = corners[i];
        let (sx, sy) = world.apply(lx, ly);
        ClipVert {
            x: sx,
            y: sy,
            color: [255.0; 4],
            u,
            v,
        }
    });
    clip_fan(&poly, clip, |a, b, c| {
        emit_tex_tri(dl, tex, modulate, a, b, c, clip, screen)
    });
}

/// Emit one TEX_TRI op (degenerate triangles after rounding are dropped).
fn emit_tex_tri(
    dl: &mut DrawList,
    tex: u32,
    modulate: u32,
    v0: &ClipVert,
    v1: &ClipVert,
    v2: &ClipVert,
    clip: &Clip,
    screen: (f32, f32),
) {
    let px = |v: &ClipVert| {
        (
            clampf(roundf(clampf(v.x, clip.x0, clip.x1)), 0.0, screen.0),
            clampf(roundf(clampf(v.y, clip.y0, clip.y1)), 0.0, screen.1),
        )
    };
    let (x0, y0) = px(v0);
    let (x1, y1) = px(v1);
    let (x2, y2) = px(v2);
    let area2 = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if area2 == 0.0 {
        return;
    }
    dl.words.push(spec::draw_op::TEX_TRI);
    dl.words.push(tex);
    for (xy, vert) in [((x0, y0), v0), ((x1, y1), v1), ((x2, y2), v2)] {
        dl.words.push(xy_word(xy.0, xy.1));
        dl.words.push(vert.u.to_bits());
        dl.words.push(vert.v.to_bits());
    }
    dl.words.push(modulate);
}

/// Stack capacity for a clipped polygon: a convex quad gains at most one
/// vertex per clip edge.
const CLIP_STACK: usize = 8;

const CLIP_VERT_ZERO: ClipVert = ClipVert {
    x: 0.0,
    y: 0.0,
    color: [0.0; 4],
    u: 0.0,
    v: 0.0,
};

/// One clip half-plane: keep `coord <= bound` (`keep_leq`) or `coord >= bound`
/// on `axis` (0 = x, 1 = y).
#[derive(Clone, Copy)]
struct ClipEdge {
    axis: usize,
    bound: f32,
    keep_leq: bool,
}

impl ClipEdge {
    fn all(clip: &Clip) -> [ClipEdge; 4] {
        let edge = |axis, bound, keep_leq| ClipEdge {
            axis,
            bound,
            keep_leq,
        };
        [
            edge(0, clip.x0, false),
            edge(0, clip.x1, true),
            edge(1, clip.y0, false),
            edge(1, clip.y1, true),
        ]
    }

    fn coord(&self, v: &ClipVert) -> f32 {
        if self.axis == 0 {
            v.x
        } else {
            v.y
        }
    }

    fn inside(&self, v: &ClipVert) -> bool {
        if self.keep_leq {
            self.coord(v) <= self.bound
        } else {
            self.coord(v) >= self.bound
        }
    }

    /// Where edge a→b crosses the bound, colors and UVs interpolated.
    fn cut(&self, a: &ClipVert, b: &ClipVert) -> ClipVert {
        let da = self.coord(a) - self.bound;
        let db = self.coord(b) - self.bound;
        lerp_vert(a, b, da / (da - db))
    }
}

/// Output of one clip pass; `push` reports false once the sink is full.
trait ClipSink {
    fn push(&mut self, v: ClipVert) -> bool;
}

impl ClipSink for Vec<ClipVert> {
    fn push(&mut self, v: ClipVert) -> bool {
        Vec::push(self, v);
        true
    }
}

struct StackPoly {
    verts: [ClipVert; CLIP_STACK],
    len: usize,
}

impl StackPoly {
    fn verts(&self) -> &[ClipVert] {
        &self.verts[..self.len]
    }
}

impl ClipSink for StackPoly {
    fn push(&mut self, v: ClipVert) -> bool {
        if self.len == CLIP_STACK {
            return false;
        }
        self.verts[self.len] = v;
        self.len += 1;
        true
    }
}

/// Clip `cur` against one half-plane into `out` (Sutherland-Hodgman). False
/// when `out` filled up before the pass finished.
fn clip_pass(cur: &[ClipVert], edge: ClipEdge, out: &mut impl ClipSink) -> bool {
    for i in 0..cur.len() {
        let a = cur[i];
        let b = cur[(i + 1) % cur.len()];
        let (ia, ib) = (edge.inside(&a), edge.inside(&b));
        if ia && !out.push(a) {
            return false;
        }
        if ia != ib && !out.push(edge.cut(&a, &b)) {
            return false;
        }
    }
    true
}

/// Clip a convex polygon against the 4 half-planes of `clip`, interpolating
/// vertex colors along cut edges, and fan the result into `tri(v0, vi, vi+1)`.
///
/// Not inlined: the clip buffers live in this frame only, never in the
/// recursive paint walk that calls it.
#[inline(never)]
fn clip_fan(poly: &[ClipVert], clip: &Clip, mut tri: impl FnMut(&ClipVert, &ClipVert, &ClipVert)) {
    let mut fan = |verts: &[ClipVert]| {
        for i in 1..verts.len().saturating_sub(1) {
            tri(&verts[0], &verts[i], &verts[i + 1]);
        }
    };
    // Every vertex inside every half-plane: each pass would copy the polygon
    // unchanged.
    if poly
        .iter()
        .all(|v| v.x >= clip.x0 && v.x <= clip.x1 && v.y >= clip.y0 && v.y <= clip.y1)
    {
        fan(poly);
        return;
    }
    if poly.len() <= CLIP_STACK {
        let mut bufs = [
            StackPoly {
                verts: [CLIP_VERT_ZERO; CLIP_STACK],
                len: 0,
            },
            StackPoly {
                verts: [CLIP_VERT_ZERO; CLIP_STACK],
                len: 0,
            },
        ];
        bufs[0].verts[..poly.len()].copy_from_slice(poly);
        bufs[0].len = poly.len();
        let mut from = 0;
        let mut fits = true;
        for edge in ClipEdge::all(clip) {
            if bufs[from].len == 0 {
                break;
            }
            let (lo, hi) = bufs.split_at_mut(1);
            let (src, dst) = if from == 0 {
                (&lo[0], &mut hi[0])
            } else {
                (&hi[0], &mut lo[0])
            };
            dst.len = 0;
            if !clip_pass(src.verts(), edge, dst) {
                fits = false;
                break;
            }
            from ^= 1;
        }
        if fits {
            fan(bufs[from].verts());
            return;
        }
    }
    // A polygon that outgrows the stack takes the same passes on the heap.
    let mut cur = poly.to_vec();
    for edge in ClipEdge::all(clip) {
        if cur.is_empty() {
            break;
        }
        let mut next = Vec::with_capacity(cur.len() + 1);
        clip_pass(&cur, edge, &mut next);
        cur = next;
    }
    fan(&cur);
}

/// Emit one TRI op (degenerate triangles after rounding are dropped).
fn emit_tri(
    dl: &mut DrawList,
    v0: &ClipVert,
    v1: &ClipVert,
    v2: &ClipVert,
    clip: &Clip,
    screen: (f32, f32),
) {
    // Round + final clamp (interpolation is exact at clip bounds but stay
    // paranoid about float dust).
    let px = |v: &ClipVert| {
        (
            clampf(roundf(clampf(v.x, clip.x0, clip.x1)), 0.0, screen.0),
            clampf(roundf(clampf(v.y, clip.y0, clip.y1)), 0.0, screen.1),
        )
    };
    let (x0, y0) = px(v0);
    let (x1, y1) = px(v1);
    let (x2, y2) = px(v2);
    // Degenerate (zero-area after rounding)?
    let area2 = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if area2 == 0.0 {
        return;
    }
    dl.words.push(spec::draw_op::TRI);
    dl.words.push(xy_word(x0, y0));
    dl.words.push(xy_word(x1, y1));
    dl.words.push(xy_word(x2, y2));
    dl.words.push(pack(v0.color));
    dl.words.push(pack(v1.color));
    dl.words.push(pack(v2.color));
}

#[cfg(test)]
mod clip_tests {
    use super::*;

    /// The clip as a single growable pass per edge: the algorithm `clip_fan`
    /// must reproduce bit for bit on every path.
    fn reference(poly: &[ClipVert], clip: &Clip) -> Vec<ClipVert> {
        let mut cur = poly.to_vec();
        for edge in ClipEdge::all(clip) {
            if cur.is_empty() {
                break;
            }
            let mut next = Vec::new();
            for i in 0..cur.len() {
                let (a, b) = (cur[i], cur[(i + 1) % cur.len()]);
                if edge.inside(&a) {
                    next.push(a);
                }
                if edge.inside(&a) != edge.inside(&b) {
                    next.push(edge.cut(&a, &b));
                }
            }
            cur = next;
        }
        cur
    }

    fn bits(v: &ClipVert) -> [u32; 8] {
        [
            v.x.to_bits(),
            v.y.to_bits(),
            v.u.to_bits(),
            v.v.to_bits(),
            v.color[0].to_bits(),
            v.color[1].to_bits(),
            v.color[2].to_bits(),
            v.color[3].to_bits(),
        ]
    }

    fn fan_of(poly: &[ClipVert], clip: &Clip) -> Vec<[[u32; 8]; 3]> {
        let mut tris = Vec::new();
        clip_fan(poly, clip, |a, b, c| tris.push([bits(a), bits(b), bits(c)]));
        tris
    }

    fn expected_fan(verts: &[ClipVert]) -> Vec<[[u32; 8]; 3]> {
        (1..verts.len().saturating_sub(1))
            .map(|i| [bits(&verts[0]), bits(&verts[i]), bits(&verts[i + 1])])
            .collect()
    }

    fn poly(points: &[(f32, f32)]) -> Vec<ClipVert> {
        points
            .iter()
            .enumerate()
            .map(|(i, &(x, y))| ClipVert {
                x,
                y,
                color: [i as f32 * 40.0, 255.0, 0.0, 128.0],
                u: x / 100.0,
                v: y / 100.0,
            })
            .collect()
    }

    const CLIP: Clip = Clip {
        x0: 10.0,
        y0: 10.0,
        x1: 90.0,
        y1: 90.0,
    };

    #[test]
    fn inside_quad_fans_the_input_unchanged() {
        let quad = poly(&[(20.0, 20.0), (80.0, 25.0), (75.0, 80.0), (15.0, 70.0)]);
        assert_eq!(fan_of(&quad, &CLIP), expected_fan(&quad));
    }

    #[test]
    fn clipped_quads_match_the_reference_up_to_the_stack_capacity() {
        let one_edge = poly(&[(50.0, 20.0), (120.0, 30.0), (110.0, 80.0), (40.0, 70.0)]);
        // A square rotated 45° around the clip centre, corners past all four
        // edges: an octagon, exactly CLIP_STACK vertices.
        let octagon = poly(&[(50.0, -5.0), (105.0, 50.0), (50.0, 105.0), (-5.0, 50.0)]);
        assert_eq!(reference(&octagon, &CLIP).len(), CLIP_STACK);
        for quad in [one_edge, octagon] {
            assert_eq!(fan_of(&quad, &CLIP), expected_fan(&reference(&quad, &CLIP)));
        }
    }

    #[test]
    fn a_polygon_that_outgrows_the_stack_falls_back_to_the_heap() {
        // Self-intersecting zigzag: each pass can add more than one vertex.
        let zigzag = poly(&[
            (0.0, 50.0),
            (100.0, 0.0),
            (5.0, 95.0),
            (95.0, 5.0),
            (0.0, 100.0),
            (100.0, 50.0),
        ]);
        let expected = reference(&zigzag, &CLIP);
        assert!(
            expected.len() > CLIP_STACK,
            "the fixture must overflow ({} vertices)",
            expected.len()
        );
        assert_eq!(fan_of(&zigzag, &CLIP), expected_fan(&expected));
    }

    #[test]
    fn an_outside_quad_emits_nothing() {
        let quad = poly(&[
            (100.0, 100.0),
            (120.0, 100.0),
            (120.0, 120.0),
            (100.0, 120.0),
        ]);
        assert!(fan_of(&quad, &CLIP).is_empty());
    }
}
