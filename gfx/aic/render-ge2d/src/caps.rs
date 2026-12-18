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

/// Capabilities of an ArtInChip GE2D executor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    /// Opaque rectangle fills (`GE_NO_GRADIENT`, `alpha_en = 0`).
    pub fill_opaque: bool,
    /// Translucent solid rectangle fills (`GE_NO_GRADIENT`, `alpha_en = 1`).
    pub fill_alpha: bool,
    /// A8 coverage planes blended with one fixed color.
    pub a8_blend: bool,
    /// Two-stop axis linear gradients (`GE_H_LINEAR_GRADIENT` / `GE_V_LINEAR_GRADIENT`).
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
    /// Textures register in their portable PocketJS `tex_format` layouts.
    pub portable_textures: bool,
    /// Executor owns a copy of registered textures so portable textures remain
    /// valid after `render` returns in Deferred mode.
    pub owned_textures: bool,
    /// Largest extent in physical pixels per axis in one GE2D command (4096 on D125).
    pub coordinate_limit: u32,
    /// Minimum source and destination extent when GE2D scaler is active (4 on D125).
    pub min_scale_extent: u32,
    /// Required byte alignment for each row stride of an A8 mask plane.
    pub mask_row_align: u32,
    /// Bytes per executor-owned A8 plane.
    pub mask_bytes: u32,
    /// RGB565 pixels per executor-owned CPU fallback tile.
    pub tile_pixels: u32,
    pub thresholds: Thresholds,
}
