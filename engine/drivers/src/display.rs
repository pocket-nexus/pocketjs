//! Display targets and the acquire, flush, wait lifecycle.

use crate::abi;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
#[repr(u32)]
pub enum PixelFormat {
    Rgb565 = abi::POCKET_PIXEL_FORMAT_RGB565,
    Rgba8888 = abi::POCKET_PIXEL_FORMAT_RGBA8888,
    Argb8888 = abi::POCKET_PIXEL_FORMAT_ARGB8888,
    Bgr888 = abi::POCKET_PIXEL_FORMAT_BGR888,
    Gray8 = abi::POCKET_PIXEL_FORMAT_GRAY8,
    Gray4 = abi::POCKET_PIXEL_FORMAT_GRAY4,
    Mono1 = abi::POCKET_PIXEL_FORMAT_MONO1,
    /// Two bytes per pixel: the luminance that `Gray8` holds, then the
    /// [`PixelClass`] of the content that set the pixel. A panel that first
    /// shows black and white needs the class to choose between them.
    Gray8Class = abi::POCKET_PIXEL_FORMAT_GRAY8_CLASS,
}

/// What kind of content set a `Gray8Class` pixel. The class follows from the
/// operations drawn at that pixel in list order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
#[repr(u8)]
pub enum PixelClass {
    /// Colors that cover an area: fills, gradients and images.
    Tone = abi::POCKET_PIXEL_CLASS_TONE as u8,
    /// A pixel that antialiasing covered in part.
    Edge = abi::POCKET_PIXEL_CLASS_EDGE as u8,
    /// A text stroke darker than the background it covers.
    DarkInk = abi::POCKET_PIXEL_CLASS_DARK_INK as u8,
    /// A text stroke lighter than the background it covers.
    LightInk = abi::POCKET_PIXEL_CLASS_LIGHT_INK as u8,
}

impl PixelFormat {
    pub const fn bits_per_pixel(self) -> usize {
        match self {
            Self::Rgb565 | Self::Gray8Class => 16,
            Self::Rgba8888 | Self::Argb8888 => 32,
            Self::Bgr888 => 24,
            Self::Gray8 => 8,
            Self::Gray4 => 4,
            Self::Mono1 => 1,
        }
    }

    pub fn row_bytes(self, width: u32) -> Option<usize> {
        (width as usize)
            .checked_mul(self.bits_per_pixel())?
            .checked_add(7)
            .map(|bits| bits / 8)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
#[repr(u32)]
pub enum DisplayRole {
    Primary = abi::POCKET_DISPLAY_ROLE_PRIMARY,
    Auxiliary = abi::POCKET_DISPLAY_ROLE_AUXILIARY,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
#[repr(u32)]
pub enum TargetOwnership {
    CpuVisible = abi::POCKET_TARGET_CPU_VISIBLE,
    DeviceOwned = abi::POCKET_TARGET_DEVICE_OWNED,
}

/// A half-open rectangle in physical display pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum DisplayError {
    Unsupported,
    InvalidTarget,
    Failed,
}

/// Where the display's frame pacing signal originates.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
#[repr(u32)]
pub enum VsyncSource {
    None = abi::POCKET_VSYNC_NONE,
    Display = abi::POCKET_VSYNC_DEVICE,
    Timer = abi::POCKET_VSYNC_CLOCK,
}

/// Display facts used by presentation policy. Construction starts with a
/// whole-frame, single-buffer display; drivers fill the supported properties.
#[derive(Clone, Copy, Debug)]
#[non_exhaustive]
pub struct DisplayDescriptor {
    pub role: DisplayRole,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub stride_bytes: usize,
    pub target_ownership: TargetOwnership,
    pub double_buffered: bool,
    /// Number of persistent buffers in the display swapchain (e.g. `2` for
    /// double buffering, `3` for triple buffering). `0` (the default) derives
    /// the count from `double_buffered` (`2` if true, `1` if false) for
    /// backwards compatibility with existing drivers.
    pub buffer_count: u8,
    /// Two CPU staging buffers permit acquiring the next strip while the
    /// previous transfer is pending. Only valid with device frame storage.
    pub pipelined_acquire: bool,
    /// The device starts a flushed transfer only after the rendering already
    /// submitted to its target completes, as a queued buffer swap does. With
    /// a Deferred renderer, presentation flushes after render and before
    /// renderer wait. Only valid for device-owned targets.
    pub queued_flush: bool,
    pub partial_refresh: bool,
    pub refresh_granularity: [u32; 2],
    pub window_alignment: [u32; 2],
    pub device_frame_storage: bool,
    pub device_rotation: bool,
    pub device_scaling: bool,
    /// The device's scaler reads the pixels beside each pixel, so a changed
    /// pixel changes what the device shows for its neighbours too. A flushed
    /// rectangle is filtered on its own, its edge pixels repeated outward.
    /// Presentation flushes damage grown by one pixel on every side. Only
    /// valid with device scaling.
    pub filtered_scaling: bool,
    /// The device moves retained pixels inside its frame storage
    /// ([`DisplayOutput::move_pixels`]), so presentation can reuse content
    /// that only moved. Only valid with device frame storage and partial
    /// refresh.
    pub retained_move: bool,
    /// [`DisplayOutput::move_pixels`] takes the pixels from the frame the
    /// device presented last and writes them into the buffer this frame
    /// draws. Presentation then repaints what changed since that frame, not
    /// since the older one the buffer still holds, and copies the rest. Only
    /// valid with `retained_move` and two buffers.
    pub shown_copy: bool,
    /// The device draws rows of luminance textures into an acquired surface
    /// itself ([`GrayBlitter`]). Only valid with CPU-visible `Gray8` or
    /// `Gray8Class` targets.
    pub gray_blit: bool,
    pub vsync: VsyncSource,
}

impl DisplayDescriptor {
    pub fn new(
        role: DisplayRole,
        width: u32,
        height: u32,
        format: PixelFormat,
        stride_bytes: usize,
        target_ownership: TargetOwnership,
    ) -> Self {
        Self {
            role,
            width,
            height,
            format,
            stride_bytes,
            target_ownership,
            double_buffered: false,
            buffer_count: 0,
            pipelined_acquire: false,
            queued_flush: false,
            partial_refresh: false,
            refresh_granularity: [1, 1],
            window_alignment: [1, 1],
            device_frame_storage: false,
            device_rotation: false,
            device_scaling: false,
            filtered_scaling: false,
            retained_move: false,
            shown_copy: false,
            gray_blit: false,
            vsync: VsyncSource::None,
        }
    }

    /// Effective swapchain buffer count: explicit [`Self::buffer_count`] when
    /// non-zero, otherwise `2` when [`Self::double_buffered`] is set and `1`
    /// otherwise.
    #[inline]
    pub const fn effective_buffer_count(&self) -> usize {
        if self.buffer_count > 0 {
            self.buffer_count as usize
        } else if self.double_buffered {
            2
        } else {
            1
        }
    }
}

/// Exclusive CPU access to one acquired region. Row zero begins at the
/// region's origin; a strip does not grant access to the rest of a display.
/// Bytes between rows are padding; renderers must honor region and stride.
///
/// ```compile_fail
/// use pocket_drivers::{Surface, Rect, PixelFormat};
/// let mut bytes = [0u8; 2];
/// let surface = Surface::new(&mut bytes, Rect::new(0, 0, 1, 1), 2,
///     PixelFormat::Rgb565).unwrap();
/// bytes[0] = 1; // The surface still holds the exclusive borrow.
/// assert_eq!(surface.pixels()[0], 0);
/// ```
pub struct Surface<'a> {
    pixels: &'a mut [u8],
    region: Rect,
    stride_bytes: usize,
    format: PixelFormat,
    blitter: Option<&'a mut dyn GrayBlitter>,
}

/// Rows of a luminance texture that the owner of a [`Surface`] may draw into
/// it: `height` rows of `width` pixels, one texel each.
pub struct GrayBlit<'a> {
    /// From the first pixel to the last, rows `stride_bytes` apart.
    pub pixels: &'a mut [u8],
    pub stride_bytes: usize,
    /// `Gray8` or `Gray8Class`.
    pub format: PixelFormat,
    pub width: u32,
    pub height: u32,
    /// The whole texture, one byte a texel in rows of `texel_width`.
    pub texels: &'a [u8],
    pub texel_width: u32,
    /// The texel of the first pixel. A pixel that lies `dx` columns and `dy`
    /// rows from the first shows the texel in column `x + dx` of row `y + dy`.
    pub x: u32,
    pub y: u32,
    /// The RGBA colors of palette texels, whose color channels are equal;
    /// `None` when the texels are luminance.
    pub palette: Option<&'a [[u8; 4]; 256]>,
    /// Texels and a palette that keep their address and revision keep their
    /// bytes.
    pub revision: u64,
}

/// A shorter borrow of a blitter that is held for longer.
fn reborrow<'s>(blitter: &'s mut Option<&mut dyn GrayBlitter>) -> Option<&'s mut dyn GrayBlitter> {
    match blitter {
        Some(blitter) => Some(&mut **blitter),
        None => None,
    }
}

/// Draws the rows of a [`GrayBlit`] in place of the software rasterizer.
pub trait GrayBlitter {
    /// Write the bytes the rasterizer writes and return `true` when they are
    /// written: a texel of alpha 255 sets the luminance of its pixel and, in
    /// `Gray8Class`, [`PixelClass::Tone`]; a texel of alpha 0 leaves its
    /// pixel. Luminance texels have alpha 255. `false` declines the rows
    /// before one of their pixels is written.
    fn blit(&mut self, blit: GrayBlit<'_>) -> bool;
}

impl<'a> Surface<'a> {
    pub fn new(
        pixels: &'a mut [u8],
        region: Rect,
        stride_bytes: usize,
        format: PixelFormat,
    ) -> Result<Self, DisplayError> {
        let row_bytes = format
            .row_bytes(region.width)
            .ok_or(DisplayError::InvalidTarget)?;
        if region.width == 0 || region.height == 0 || stride_bytes < row_bytes {
            return Err(DisplayError::InvalidTarget);
        }
        let needed = stride_bytes
            .checked_mul(region.height as usize - 1)
            .and_then(|prefix| prefix.checked_add(row_bytes))
            .ok_or(DisplayError::InvalidTarget)?;
        if pixels.len() < needed {
            return Err(DisplayError::InvalidTarget);
        }
        Ok(Self {
            pixels: &mut pixels[..needed],
            region,
            stride_bytes,
            format,
            blitter: None,
        })
    }

    /// Let the owner of the pixels draw luminance textures itself. Only a
    /// `Gray8` or `Gray8Class` surface asks it.
    pub fn with_blitter(mut self, blitter: &'a mut dyn GrayBlitter) -> Self {
        self.blitter = Some(blitter);
        self
    }

    /// The pixels and the blitter, to hold both.
    pub fn parts_mut(&mut self) -> (&mut [u8], Option<&mut dyn GrayBlitter>) {
        (self.pixels, reborrow(&mut self.blitter))
    }

    pub fn pixels(&self) -> &[u8] {
        self.pixels
    }
    pub fn pixels_mut(&mut self) -> &mut [u8] {
        self.pixels
    }
    pub fn region(&self) -> Rect {
        self.region
    }
    pub fn stride_bytes(&self) -> usize {
        self.stride_bytes
    }
    pub fn format(&self) -> PixelFormat {
        self.format
    }
}

/// A driver-owned target identity, never a CPU pointer. The renderer and
/// display agree on the handle at registration; safe code cannot dereference it.
/// Handles are untrusted: drivers must reject unknown, stale, or foreign
/// handles before using their backing resources.
#[derive(Debug)]
#[non_exhaustive]
pub struct DeviceTarget {
    pub handle: u64,
    pub region: Rect,
    pub format: PixelFormat,
}

impl DeviceTarget {
    pub const fn new(handle: u64, region: Rect, format: PixelFormat) -> Self {
        Self {
            handle,
            region,
            format,
        }
    }
}

#[non_exhaustive]
pub enum Target<'a> {
    CpuVisible(Surface<'a>),
    DeviceOwned(DeviceTarget),
}

impl Target<'_> {
    pub fn ownership(&self) -> TargetOwnership {
        match self {
            Self::CpuVisible(_) => TargetOwnership::CpuVisible,
            Self::DeviceOwned(_) => TargetOwnership::DeviceOwned,
        }
    }
    pub fn format(&self) -> PixelFormat {
        match self {
            Self::CpuVisible(s) => s.format(),
            Self::DeviceOwned(t) => t.format,
        }
    }
    pub fn region(&self) -> Rect {
        match self {
            Self::CpuVisible(s) => s.region(),
            Self::DeviceOwned(t) => t.region,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BufferIdentity {
    pub buffer: u64,
    pub generation: u64,
}

/// A display owns its buffers and pending transfers. After `flush`, it must
/// prevent `acquire` from reusing a buffer until the corresponding `wait` ends.
/// Destruction must stop device access before releasing backing memory.
///
/// All methods are safe. Callers may drop tokens, submit unknown/repeated
/// tokens, or call methods out of order. Implementations must validate their
/// state and reject misuse or stop outstanding work; memory safety cannot
/// depend on callers following the intended presentation sequence.
pub trait DisplayOutput {
    type Token;

    fn descriptor(&self) -> DisplayDescriptor;
    /// Identity of the retained pixels being updated in this frame. A display
    /// buffer uses its own identity; GRAM uses the panel's identity. The value
    /// stays fixed through every acquire/flush/wait in this frame. Increment
    /// generation after reset, external pixel writes or changed output rules.
    /// None requires complete redraws. This call never publishes a frame.
    fn frame_identity(&mut self) -> Result<Option<BufferIdentity>, DisplayError> {
        Ok(None)
    }
    fn acquire(&mut self, region: Rect) -> Result<Target<'_>, DisplayError>;
    /// Called after the renderer's wait, or after render and before that wait
    /// when the descriptor declares `queued_flush` and the renderer is
    /// Deferred. An error means all work started by this call was drained or
    /// cancelled; the device no longer reads it.
    fn flush(&mut self, regions: &[Rect]) -> Result<Self::Token, DisplayError>;
    /// Consumes the transfer token. Both success and failure are terminal:
    /// the device has stopped reading the target. There is no pending/timeout
    /// result; a hung device must be reset before an error can be returned.
    /// A `queued_flush` device that guards its scanout buffers with its own
    /// synchronization may return once the queued transfer no longer reads
    /// memory released by renderer retirement.
    fn wait(&mut self, token: Self::Token) -> Result<(), DisplayError>;
    fn vsync(&mut self) -> VsyncSource;
    /// Move retained pixels for a `retained_move` display: every pixel of
    /// `destination` takes the value of the pixel at `(-dx, -dy)` from it.
    /// Called after [`frame_identity`](Self::frame_identity) and before the
    /// frame's first acquire; the move completes before any later flush
    /// writes the pixels it covers. A `shown_copy` display reads the frame it
    /// presented last instead of the buffer `frame_identity` named, and may
    /// get several calls for one frame, with a zero offset for pixels that
    /// frame already holds. `Unsupported` declines this move: the pixels stay and
    /// presentation repaints `destination`. Any other error leaves
    /// `destination` undefined.
    fn move_pixels(&mut self, destination: Rect, dx: i32, dy: i32) -> Result<(), DisplayError> {
        let _ = (destination, dx, dy);
        Err(DisplayError::Unsupported)
    }
    /// Physical rectangles the display needs repainted this frame besides
    /// the frame's own damage: a host overlay whose face changed, or whose
    /// pixels a move carried along. Called once per frame after
    /// [`frame_identity`](Self::frame_identity) and the frame's move, before
    /// its first acquire. Returns how many of `out` it filled.
    fn host_damage(&mut self, out: &mut [Rect; HOST_DAMAGE_RECTS]) -> usize {
        let _ = out;
        0
    }
}

/// Rectangles one [`DisplayOutput::host_damage`] call may report.
pub const HOST_DAMAGE_RECTS: usize = 4;
