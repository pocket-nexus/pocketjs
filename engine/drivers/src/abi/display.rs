use super::*;
use crate::{
    BufferIdentity, DeviceTarget, DisplayDescriptor, DisplayError, DisplayOutput, DisplayRole,
    GrayBlit, GrayBlitter, PixelFormat, Rect, Surface, Target, TargetOwnership, VsyncSource,
    HOST_DAMAGE_RECTS,
};
use core::ffi::c_void;

/// The display's `blit` callback.
struct CBlitter {
    callback: PocketDisplayBlitFn,
    context: *mut c_void,
}

impl GrayBlitter for CBlitter {
    fn blit(&mut self, blit: GrayBlit<'_>) -> bool {
        let raw = PocketGrayBlit {
            struct_size: core::mem::size_of::<PocketGrayBlit>(),
            pixels: blit.pixels.as_mut_ptr(),
            stride_bytes: blit.stride_bytes,
            pixel_format: blit.format as u32,
            width: blit.width,
            height: blit.height,
            texels: blit.texels.as_ptr(),
            texel_byte_length: blit.texels.len(),
            texel_width: blit.texel_width,
            x: blit.x,
            y: blit.y,
            format: if blit.palette.is_some() {
                pocket_spec::tex_format::INDEXED8
            } else {
                pocket_spec::tex_format::GRAY8
            },
            palette: blit
                .palette
                .map_or(core::ptr::null(), |palette| palette.as_ptr().cast()),
            revision: blit.revision,
        };
        // The callback writes through `raw.pixels`, which borrows the rows.
        unsafe { (self.callback)(self.context, &raw) == POCKET_STATUS_OK }
    }
}

struct PendingTransfer {
    id: u64,
    native: u64,
    range: Option<(usize, usize)>,
}

pub struct CDisplay {
    table: PocketDisplayOutputV1,
    context: *mut c_void,
    descriptor: DisplayDescriptor,
    acquired: bool,
    pending: alloc::vec::Vec<PendingTransfer>,
    acquired_range: Option<(usize, usize)>,
    next: u64,
    blitter: Option<CBlitter>,
}
impl CDisplay {
    /// # Safety
    /// Callback storage remains live and acquired surfaces obey the exclusive
    /// access and terminal-error promises of the C ABI.
    pub unsafe fn new(
        table: *const PocketDisplayOutputV1,
        context: *mut c_void,
    ) -> Result<Self, AdapterError> {
        let table =
            unsafe { PocketDisplayOutputV1::read_prefix(table) }.ok_or(AdapterError::Invalid)?;
        let callback = table.descriptor.ok_or(AdapterError::Unsupported)?;
        if table.acquire.is_none() || table.flush.is_none() || table.wait.is_none() {
            return Err(AdapterError::Unsupported);
        }
        let mut raw = PocketDisplayDescriptor::empty();
        check(unsafe { callback(context, &mut raw) })?;
        let raw =
            unsafe { PocketDisplayDescriptor::read_prefix(&raw) }.ok_or(AdapterError::Invalid)?;
        let role = match raw.role {
            POCKET_DISPLAY_ROLE_PRIMARY => DisplayRole::Primary,
            POCKET_DISPLAY_ROLE_AUXILIARY => DisplayRole::Auxiliary,
            _ => return Err(AdapterError::Unsupported),
        };
        let format = pixel_format(raw.pixel_format)?;
        if raw.width == 0 || raw.height == 0 {
            return Err(AdapterError::Invalid);
        }
        let own = ownership(raw.target_kind)?;
        if own == TargetOwnership::CpuVisible
            && raw.stride_bytes < format.row_bytes(raw.width).ok_or(AdapterError::Invalid)?
        {
            return Err(AdapterError::Invalid);
        }
        let mut descriptor =
            DisplayDescriptor::new(role, raw.width, raw.height, format, raw.stride_bytes, own);
        descriptor.double_buffered = raw.flags & POCKET_DISPLAY_DOUBLE_BUFFERED != 0;
        if raw.struct_size
            >= core::mem::offset_of!(PocketDisplayDescriptor, buffer_count)
                + core::mem::size_of::<u32>()
        {
            if raw.buffer_count > u8::MAX as u32
                || (descriptor.double_buffered && raw.buffer_count == 1)
            {
                return Err(AdapterError::Invalid);
            }
            descriptor.buffer_count = raw.buffer_count as u8;
        }
        descriptor.pipelined_acquire = raw.flags & POCKET_DISPLAY_PIPELINED_ACQUIRE != 0;
        descriptor.queued_flush = raw.flags & POCKET_DISPLAY_QUEUED_FLUSH != 0;
        descriptor.partial_refresh = raw.flags & POCKET_DISPLAY_PARTIAL_REFRESH != 0;
        descriptor.device_frame_storage = raw.flags & POCKET_DISPLAY_FRAME_STORAGE != 0;
        descriptor.device_rotation = raw.flags & POCKET_DISPLAY_DEVICE_ROTATION != 0;
        descriptor.device_scaling = raw.flags & POCKET_DISPLAY_DEVICE_SCALING != 0;
        descriptor.filtered_scaling = raw.flags & POCKET_DISPLAY_FILTERED_SCALING != 0;
        if descriptor.filtered_scaling && !descriptor.device_scaling {
            return Err(AdapterError::Invalid);
        }
        descriptor.retained_move = raw.flags & POCKET_DISPLAY_RETAINED_MOVE != 0;
        if descriptor.retained_move
            && (table.move_pixels.is_none()
                || !descriptor.device_frame_storage
                || !descriptor.partial_refresh)
        {
            return Err(AdapterError::Invalid);
        }
        descriptor.shown_copy = raw.flags & POCKET_DISPLAY_SHOWN_COPY != 0;
        if descriptor.shown_copy
            && (!descriptor.retained_move || descriptor.effective_buffer_count() != 2)
        {
            return Err(AdapterError::Invalid);
        }
        descriptor.gray_blit = raw.flags & POCKET_DISPLAY_GRAY_BLIT != 0;
        if descriptor.gray_blit
            && (table.blit.is_none()
                || own != TargetOwnership::CpuVisible
                || !matches!(format, PixelFormat::Gray8 | PixelFormat::Gray8Class))
        {
            return Err(AdapterError::Invalid);
        }
        if descriptor.pipelined_acquire
            && (descriptor.effective_buffer_count() < 2
                || !descriptor.device_frame_storage
                || own != TargetOwnership::CpuVisible)
            || descriptor.queued_flush && own != TargetOwnership::DeviceOwned
        {
            return Err(AdapterError::Invalid);
        }
        macro_rules! positive {
            ($field:ident) => {
                if raw.struct_size
                    < core::mem::offset_of!(PocketDisplayDescriptor, $field)
                        + core::mem::size_of::<u32>()
                {
                    1
                } else if raw.$field == 0 {
                    return Err(AdapterError::Invalid);
                } else {
                    raw.$field
                }
            };
        }
        descriptor.refresh_granularity = [positive!(refresh_width), positive!(refresh_height)];
        descriptor.window_alignment =
            [positive!(window_x_alignment), positive!(window_y_alignment)];
        descriptor.vsync = vsync(raw.vsync_source)?;
        let blitter = table
            .blit
            .filter(|_| descriptor.gray_blit)
            .map(|callback| CBlitter { callback, context });
        Ok(Self {
            table,
            context,
            descriptor,
            acquired: false,
            pending: alloc::vec::Vec::new(),
            acquired_range: None,
            next: 1,
            blitter,
        })
    }
}
impl DisplayOutput for CDisplay {
    type Token = u64;
    fn descriptor(&self) -> DisplayDescriptor {
        self.descriptor
    }
    fn frame_identity(&mut self) -> Result<Option<BufferIdentity>, DisplayError> {
        if !self.pending.is_empty() {
            return Err(DisplayError::InvalidTarget);
        }
        self.acquired = false;
        self.acquired_range = None;
        let Some(callback) = self.table.frame_identity else {
            return Ok(None);
        };
        let mut raw = PocketBufferIdentity::empty();
        let status = unsafe { callback(self.context, &mut raw) };
        if status == POCKET_STATUS_UNSUPPORTED {
            return Ok(None);
        }
        check(status).map_err(display_error)?;
        let raw = unsafe { PocketBufferIdentity::read_prefix(&raw) }
            .ok_or(DisplayError::InvalidTarget)?;
        if raw.struct_size < core::mem::offset_of!(PocketBufferIdentity, generation) + 8 {
            return Err(DisplayError::InvalidTarget);
        }
        Ok(Some(BufferIdentity {
            buffer: raw.buffer,
            generation: raw.generation,
        }))
    }
    fn acquire(&mut self, region: Rect) -> Result<Target<'_>, DisplayError> {
        if self.pending.len()
            >= if self.descriptor.pipelined_acquire {
                2
            } else {
                1
            }
            || region.width == 0
            || region.height == 0
            || region
                .x
                .checked_add(region.width)
                .is_none_or(|v| v > self.descriptor.width)
            || region
                .y
                .checked_add(region.height)
                .is_none_or(|v| v > self.descriptor.height)
        {
            return Err(DisplayError::InvalidTarget);
        }
        let requested = c_rect(region);
        let mut output = PocketTarget::empty();
        check(unsafe { self.table.acquire.unwrap()(self.context, &requested, &mut output) })
            .map_err(display_error)?;
        let output =
            unsafe { PocketTarget::read_prefix(&output) }.ok_or(DisplayError::InvalidTarget)?;
        let acquired = unsafe { rect(output.region) }.map_err(display_error)?;
        if acquired != region
            || pixel_format(output.pixel_format).map_err(display_error)? != self.descriptor.format
            || ownership(output.kind).map_err(display_error)? != self.descriptor.target_ownership
        {
            return Err(DisplayError::InvalidTarget);
        }
        if (output.kind == POCKET_TARGET_CPU_VISIBLE && output.device_handle != 0)
            || (output.kind == POCKET_TARGET_DEVICE_OWNED && !output.surface.is_null())
        {
            return Err(DisplayError::InvalidTarget);
        }
        let target = match output.kind {
            POCKET_TARGET_CPU_VISIBLE => {
                let surface = unsafe { PocketSurface::read_prefix(output.surface) }
                    .ok_or(DisplayError::InvalidTarget)?;
                if unsafe { rect(surface.region) }.map_err(display_error)? != acquired
                    || surface.pixel_format != output.pixel_format
                {
                    return Err(DisplayError::InvalidTarget);
                }
                let start = surface.pixels as usize;
                let end = start
                    .checked_add(surface.byte_length)
                    .ok_or(DisplayError::InvalidTarget)?;
                if self
                    .pending
                    .iter()
                    .filter_map(|entry| entry.range)
                    .any(|(a, b)| start < b && a < end)
                {
                    return Err(DisplayError::InvalidTarget);
                }
                self.acquired_range = Some((start, end));
                let bytes = unsafe { writable(surface.pixels, surface.byte_length) }
                    .map_err(display_error)?;
                let surface = Surface::new(
                    bytes,
                    acquired,
                    surface.stride_bytes,
                    self.descriptor.format,
                )?;
                Target::CpuVisible(match &mut self.blitter {
                    Some(blitter) => surface.with_blitter(blitter),
                    None => surface,
                })
            }
            POCKET_TARGET_DEVICE_OWNED => Target::DeviceOwned(DeviceTarget::new(
                output.device_handle,
                acquired,
                self.descriptor.format,
            )),
            _ => return Err(DisplayError::Unsupported),
        };
        self.acquired = true;
        Ok(target)
    }
    fn flush(&mut self, regions: &[Rect]) -> Result<u64, DisplayError> {
        if !self.acquired
            || self.pending.len()
                >= if self.descriptor.pipelined_acquire {
                    2
                } else {
                    1
                }
        {
            return Err(DisplayError::InvalidTarget);
        }
        let id = self.next;
        self.next = self.next.checked_add(1).ok_or(DisplayError::Failed)?;
        let raw: alloc::vec::Vec<_> = regions.iter().copied().map(c_rect).collect();
        let mut native = 0;
        self.acquired = false;
        check(unsafe {
            self.table.flush.unwrap()(self.context, raw.as_ptr(), raw.len(), &mut native)
        })
        .map_err(display_error)?;
        self.pending.push(PendingTransfer {
            id,
            native,
            range: self.acquired_range.take(),
        });
        Ok(id)
    }
    fn wait(&mut self, token: u64) -> Result<(), DisplayError> {
        let Some(index) = self.pending.iter().position(|entry| entry.id == token) else {
            return Err(DisplayError::InvalidTarget);
        };
        let PendingTransfer { native, .. } = self.pending.remove(index);
        check(unsafe { self.table.wait.unwrap()(self.context, native) }).map_err(display_error)
    }
    fn vsync(&mut self) -> VsyncSource {
        self.table
            .vsync
            .and_then(|callback| vsync(unsafe { callback(self.context) }).ok())
            .unwrap_or(self.descriptor.vsync)
    }
    fn move_pixels(&mut self, destination: Rect, dx: i32, dy: i32) -> Result<(), DisplayError> {
        let Some(callback) = self
            .table
            .move_pixels
            .filter(|_| self.descriptor.retained_move)
        else {
            return Err(DisplayError::Unsupported);
        };
        if self.acquired || !self.pending.is_empty() {
            return Err(DisplayError::InvalidTarget);
        }
        let raw = c_rect(destination);
        check(unsafe { callback(self.context, &raw, dx, dy) }).map_err(display_error)
    }
    fn host_damage(&mut self, out: &mut [Rect; HOST_DAMAGE_RECTS]) -> usize {
        let Some(callback) = self.table.host_damage else {
            return 0;
        };
        let mut raw = [PocketRect::empty(); HOST_DAMAGE_RECTS];
        let mut count = 0usize;
        if unsafe {
            callback(
                self.context,
                raw.as_mut_ptr(),
                HOST_DAMAGE_RECTS,
                &mut count,
            )
        } != POCKET_STATUS_OK
        {
            return 0;
        }
        let count = count.min(HOST_DAMAGE_RECTS);
        for (slot, rect) in out.iter_mut().zip(&raw[..count]) {
            *slot = Rect::new(rect.x, rect.y, rect.width, rect.height);
        }
        count
    }
}
impl Drop for CDisplay {
    fn drop(&mut self) {
        for PendingTransfer { native, .. } in self.pending.drain(..) {
            unsafe {
                self.table.wait.unwrap()(self.context, native);
            }
        }
    }
}
