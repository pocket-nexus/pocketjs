//! HPM6880 VG-Lite (GC555) and PDMA hybrid renderer with ordered software fallback.
//!
//! Targets are device-owned RGB565 framebuffers. Each frame decodes the
//! DrawList once into a plan; for every damage rectangle the emitter submits
//! [`Cmd`] batches to an [`Executor`] (VG-Lite + PDMA on HPM6880) or falls back
//! to `pocket-raster` in executor-owned RGB565 tiles copied via `TileOut` and
//! `TileIn`, preserving strict painter order.
//!
//! A8 coverage planes honor `Capabilities::mask_row_align` (16 bytes on GC555),
//! linear gradients carry their unclipped bounds alongside a scissor clip so
//! damaged and translucent gradients stay on hardware, and flat non-axis-aligned
//! quads emit `FillQuad` vector paths directly.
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
mod mesh;
mod ops;
mod plan;
mod quad;
mod renderer;
mod textures;

pub use caps::{Capabilities, Thresholds};
pub use cmd::{Bounds, Cmd, Filter, MaskId, MaskRef, Mirror, TexelUv, TileId, MODULATE_NONE};
pub use executor::{ExecError, Executor, TextureSource};
pub use geom::{Clip, Point, Quad, Rect};
pub use renderer::{HpmGpuRenderer, RenderStats, RendererConfig, Submission};
