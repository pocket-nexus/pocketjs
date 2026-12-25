//! Executor hardware capabilities read by the planner before emitting commands.

/// Physical-pixel thresholds below which transaction overhead is not worth
/// paying and the CPU tile path is used instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Thresholds {
    pub min_fill: u32,
    pub min_gradient: u32,
    pub min_blend: u32,
    pub min_blit: u32,
}

/// Capabilities of an HPM6880 VG-Lite + PDMA executor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    /// Opaque rectangle fills (PDMA or VG-Lite PE clear).
    pub fill_opaque: bool,
    /// Translucent solid rectangle fills blended in hardware.
    pub fill_alpha: bool,
    /// Four-point convex solid vector fills (`vg_lite_draw`).
    pub fill_quad: bool,
    /// A8 coverage planes blended with one fixed color (`VG_LITE_A8`).
    pub a8_blend: bool,
    /// Two-stop axis linear gradients (`vg_lite_draw_linear_grad`).
    pub gradient: bool,
    /// Linear gradients accept translucent stop colors.
    pub gradient_alpha: bool,
    /// Linear gradients honor a scissor clip smaller than the gradient box.
    pub gradient_clip: bool,
    /// Axis-aligned blits of registered textures with scaling and X mirror.
    pub blit: bool,
    /// Axis-aligned blits honor Y mirror.
    pub blit_mirror_y: bool,
    /// Axis-aligned blits accept arbitrary floating-point sub-texel UV spans.
    pub blit_subtexel: bool,
    /// Four-point affine/projective blits of registered textures.
    pub blit_quad: bool,
    /// Blits multiply texels by the DrawList's RGB modulate color.
    pub blit_modulate: bool,
    /// Textures register in their portable PocketJS `tex_format` layouts.
    pub portable_textures: bool,
    /// Executor owns a copy of registered textures, so portable textures remain
    /// valid after `render` returns in Deferred mode.
    pub owned_textures: bool,
    /// Largest extent in physical pixels per axis in one hardware command.
    pub coordinate_limit: u32,
    /// Required byte alignment for each row stride of an A8 mask plane
    /// (16 on HPM6880 GC555 due to `gcFEATURE_VG_16PIXELS_ALIGNED`).
    pub mask_row_align: u32,
    /// Bytes per executor-owned A8 plane.
    pub mask_bytes: u32,
    /// RGB565 pixels per executor-owned CPU fallback tile.
    pub tile_pixels: u32,
    pub thresholds: Thresholds,
}
