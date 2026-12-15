//! Commands emitted by the planner and executed in painter order.

use crate::geom::{Quad, Rect};

/// Texture sampling filter requested by the DrawList.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Filter {
    #[default]
    Nearest,
    Linear,
}

/// Axis flips applied to an axis-aligned blit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mirror {
    pub x: bool,
    pub y: bool,
}

/// Identity modulate word (no RGB tint, full alpha).
pub const MODULATE_NONE: u32 = 0xffff_ffff;

/// Floating-point source texel coordinates `[u0, v0, u1, v1]` stored as IEEE-754
/// bit patterns so [`Cmd`] remains `Eq`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TexelUv([u32; 4]);

impl TexelUv {
    #[inline]
    pub fn new(u0: f32, v0: f32, u1: f32, v1: f32) -> Self {
        Self([u0.to_bits(), v0.to_bits(), u1.to_bits(), v1.to_bits()])
    }

    #[inline]
    pub fn coords(self) -> [f32; 4] {
        self.0.map(f32::from_bits)
    }
}

/// Signed physical bounds for an unclipped gradient box.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bounds {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

/// One of the executor-owned A8 scratch planes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaskId(pub u8);

/// One of the executor-owned RGB565 scratch tiles used for CPU fallback.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileId(pub u8);

/// Window into an A8 plane; `stride` is aligned to `Capabilities::mask_row_align`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaskRef {
    pub mask: MaskId,
    pub offset: u32,
    pub stride: u32,
}

/// One executor command in physical target pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cmd {
    /// Opaque solid rectangle fill.
    Fill { dst: Rect, color: [u8; 3] },
    /// Translucent solid rectangle fill (src-over).
    FillAlpha {
        dst: Rect,
        color: [u8; 3],
        alpha: u8,
    },
    /// Convex four-point solid fill clipped to `clip`; `color` is packed ABGR.
    FillQuad { quad: Quad, clip: Rect, color: u32 },
    /// A8 coverage plane blended with `color` and scaled by `alpha`.
    BlendA8 {
        dst: Rect,
        mask: MaskRef,
        color: [u8; 3],
        alpha: u8,
    },
    /// Two-stop linear gradient across `bounds`, clipped to `clip`.
    /// `from` and `to` are packed ABGR; `direction` is a `pocket_spec::GradDir`.
    Gradient {
        bounds: Bounds,
        clip: Rect,
        from: u32,
        to: u32,
        direction: u32,
    },
    /// Axis-aligned blit of registered `texture` scaling `src_rect` (or
    /// fractional `subtexel` texel coordinates across `clip`) onto `dst`,
    /// writes clipped to `clip`.
    Blit {
        texture: u32,
        src_rect: Rect,
        subtexel: Option<TexelUv>,
        dst: Rect,
        clip: Rect,
        mirror: Mirror,
        modulate: u32,
        filter: Filter,
    },
    /// Four-point affine/projective blit of registered `texture` mapping
    /// `src_rect` edges onto `quad` (TL, BL, BR, TR), writes clipped to `clip`.
    BlitQuad {
        texture: u32,
        src_rect: Rect,
        quad: Quad,
        clip: Rect,
        modulate: u32,
        filter: Filter,
    },
    /// Copy target pixels of `src` into a tightly packed RGB565 tile.
    TileOut { tile: TileId, src: Rect },
    /// Copy a tightly packed RGB565 tile back over `dst`.
    TileIn { tile: TileId, dst: Rect },
    /// Complete every earlier command before continuing.
    Fence,
}
