//! Hardware executor trait implemented by the C VG-Lite + PDMA backend or host tests.

use crate::caps::Capabilities;
use crate::cmd::{Cmd, MaskId, TileId};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExecError {
    /// Request cannot run on this executor; nothing was written.
    Unsupported,
    /// Executor failed and drained/stopped all submitted work.
    Failed,
}

/// Portable PocketJS texture descriptor passed to [`Executor::register_texture`].
#[derive(Clone, Copy, Debug)]
pub struct TextureSource<'a> {
    pub format: u32,
    pub width: u32,
    pub height: u32,
    pub pixels: &'a [u8],
    pub palette: Option<&'a [u8]>,
}

/// A hardware executor bound to one RGB565 device target at a time.
pub trait Executor {
    /// Constant hardware capabilities of this executor.
    fn caps(&self) -> Capabilities;

    /// Wait for earlier work and bind `target` (`width` x `height` RGB565).
    fn begin(&mut self, target: u64, width: u32, height: u32) -> Result<(), ExecError>;

    /// Submit `cmds` in painter order.
    fn submit(&mut self, cmds: &[Cmd]) -> Result<(), ExecError>;

    /// Kick queued commands to hardware asynchronously without blocking.
    fn flush(&mut self) -> Result<(), ExecError> {
        Ok(())
    }

    /// Complete all submitted commands.
    fn fence(&mut self) -> Result<(), ExecError>;

    /// Complete all submitted commands and release the target.
    fn end(&mut self) -> Result<(), ExecError>;

    /// CPU-writable A8 scratch plane `mask` (at least `caps.mask_bytes` bytes).
    fn mask_mut(&mut self, mask: MaskId) -> &mut [u8];

    /// CPU-writable RGB565 scratch tile `tile` (at least `caps.tile_pixels` pixels).
    fn tile_mut(&mut self, tile: TileId) -> &mut [u16];

    /// Register a texture and return its nonzero id. `Unsupported` leaves the
    /// texture to software fallback.
    ///
    /// # Safety
    /// When `caps.owned_textures` is false, the caller keeps `source`'s storage
    /// valid and unchanged until every command referencing the returned id has
    /// completed.
    unsafe fn register_texture(&mut self, source: &TextureSource<'_>) -> Result<u32, ExecError>;

    /// Release a previously registered texture id after all referencing commands
    /// have completed.
    fn release_texture(&mut self, id: u32);
}
