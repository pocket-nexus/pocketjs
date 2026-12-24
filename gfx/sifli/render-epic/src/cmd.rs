//! Commands the planner emits and an executor runs in painter order.
//!
//! Every rectangle and point is in physical pixels of the target bound by
//! [`crate::Executor::begin`]. Texture sources are ids the executor returned
//! from [`crate::Executor::register_texture`], so a command never borrows
//! frame data.
//!
//! `under` is the RGB565 value every target pixel the command can write
//! holds, unless a later command of the frame covers the pixel. The executor
//! may blend over that color and leave the target unread; the finished frame
//! is the same.

use crate::geom::{Frame, Quad, Rect};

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

/// Identity modulate word (no color change, full alpha).
pub const MODULATE_NONE: u32 = 0xffff_ffff;

/// Where a blit reads its texels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TexSrc {
    /// A texture the executor registered.
    Texture { id: u32 },
    /// One ABGR color covering the whole source rectangle.
    Solid { abgr: u32 },
}

/// One of the executor-owned scratch planes for coverage and small images.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaskId(pub u8);

/// One of the executor-owned RGB565 scratch tiles used for CPU fallback.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileId(pub u8);

/// A window into a scratch plane: byte `offset + y * stride + x` covers the
/// target pixel at `(rect.x + x, rect.y + y)` of the command's rectangle. For
/// four-byte pixels `x` counts four bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MaskRef {
    pub mask: MaskId,
    pub offset: u32,
    pub stride: u32,
}

/// Gradient colors at the rectangle's corners, packed ABGR.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Corners {
    pub top_left: u32,
    pub top_right: u32,
    pub bottom_left: u32,
    pub bottom_right: u32,
}

/// One executor command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cmd {
    /// Opaque fill.
    Fill { dst: Rect, color: [u8; 3] },
    /// Solid color blended with `alpha` (src-over).
    FillAlpha {
        dst: Rect,
        color: [u8; 3],
        alpha: u8,
    },
    /// A8 coverage blended with one color; `alpha` scales every coverage
    /// byte.
    BlendA8 {
        dst: Rect,
        mask: MaskRef,
        color: [u8; 3],
        alpha: u8,
        under: Option<u16>,
    },
    /// B, G, R, A pixels of a scratch plane blended over `dst` (src-over,
    /// straight alpha). Offset and stride are multiples of four.
    BlendImage {
        dst: Rect,
        image: MaskRef,
        under: Option<u16>,
    },
    /// Two-axis linear gradient between four corner colors over `dst`, drawn
    /// inside `clip` and blended by the corners' alpha. Without
    /// [`crate::Capabilities::gradient_clip`] `clip` equals `dst` and every
    /// corner is opaque.
    Gradient {
        dst: Frame,
        clip: Rect,
        corners: Corners,
        under: Option<u16>,
    },
    /// Axis-aligned texture blit: `src_rect` texels scaled to `dst`, writes
    /// clipped to `clip` without changing the sampling phase. Without
    /// [`crate::Capabilities::blit_offscreen`] `dst` lies inside the target.
    Blit {
        src: TexSrc,
        src_rect: Rect,
        dst: Frame,
        clip: Rect,
        mirror: Mirror,
        modulate: u32,
        filter: Filter,
        under: Option<u16>,
    },
    /// Four-point texture blit: the edges of `src_rect` map to `quad`
    /// (TL, BL, BR, TR); writes clipped to `clip`.
    BlitQuad {
        src: TexSrc,
        src_rect: Rect,
        quad: Quad,
        clip: Rect,
        modulate: u32,
        filter: Filter,
        under: Option<u16>,
    },
    /// Native texture rotation/uniform scale, after executor preflight.
    /// Vertices retain the original mapping while `clip` restricts writes.
    BlitRotate {
        src: TexSrc,
        src_rect: Rect,
        quad: Quad,
        clip: Rect,
        modulate: u32,
        filter: Filter,
        under: Option<u16>,
    },
    /// Copy target pixels of `src` into a tightly packed tile.
    TileOut { tile: TileId, src: Rect },
    /// Copy a tightly packed tile back over `dst`.
    TileIn { tile: TileId, dst: Rect },
    /// Complete every earlier command before continuing.
    Fence,
}
