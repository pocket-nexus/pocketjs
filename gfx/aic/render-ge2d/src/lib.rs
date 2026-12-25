//! ArtInChip D125 GE2D DrawList renderer with ordered software fallback.
//!
//! Targets are device-owned RGB565 framebuffers. Each frame decodes the
//! DrawList once into a plan; for every damage rectangle the emitter submits
//! [`Cmd`] batches to an [`Executor`] (`mpp_ge` CMDQ on D125) or falls back
//! to `pocket-raster` in executor-owned RGB565 tiles copied via `TileOut` and
//! `TileIn`, preserving strict painter order.
#![no_std]
extern crate alloc;

#[cfg(feature = "cabi")]
pub mod cabi;
pub mod caps;
pub mod cmd;
mod emit;
pub mod executor;
pub mod geom;
mod mask;
mod ops;
mod plan;
mod quad;
pub mod renderer;
mod textures;

pub use caps::{Capabilities, Thresholds};
pub use cmd::{Bounds, Cmd, Filter, MaskId, MaskRef, Mirror, TexelUv, TileId, MODULATE_NONE};
pub use executor::{ExecError, Executor, TextureSource};
pub use geom::{Clip, Point, Quad, Rect};
pub use renderer::{AicGe2dRenderer, RenderStats, RendererConfig, Submission};
