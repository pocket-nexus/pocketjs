use super::{Display, Scanout};
use drm::{
    buffer::{Buffer, DrmFourcc},
    control::{
        connector, crtc, dumbbuffer::DumbBuffer, framebuffer, Device as ControlDevice, Event,
        PageFlipFlags,
    },
    Device,
};
use pocket_drivers::{DisplayRole, Rect};
use std::{
    cell::{Cell, RefCell},
    fs::{File, OpenOptions},
    io,
    os::fd::{AsFd, AsRawFd, BorrowedFd},
    path::Path,
    rc::{Rc, Weak},
    time::{Duration, Instant},
};
/// One opened card. Outputs on the same card share it: DRM master belongs to
/// the file description, and page-flip events for every CRTC arrive on it.
struct Card {
    file: File,
    /// Flips completed for CRTCs whose output was not the one reading events.
    completed: RefCell<Vec<(crtc::Handle, FlipSample)>>,
}
impl AsFd for Card {
    fn as_fd(&self) -> BorrowedFd<'_> {
        self.file.as_fd()
    }
}
impl Device for Card {}
impl ControlDevice for Card {}
#[repr(C)]
struct DrmModeMapDumb {
    handle: u32,
    pad: u32,
    offset: u64,
}
// Linux UAPI `_IOWR('d', 0xB3, struct drm_mode_map_dumb)`: 3-bit dir / 13-bit
// size on MIPS, PowerPC, and SPARC; 2-bit dir / 14-bit size elsewhere.
#[cfg(any(
    target_arch = "mips",
    target_arch = "mips32r6",
    target_arch = "mips64",
    target_arch = "mips64r6",
    target_arch = "powerpc",
    target_arch = "powerpc64",
    target_arch = "sparc",
    target_arch = "sparc64",
))]
const DRM_IOCTL_MODE_MAP_DUMB: libc::Ioctl = 0xe010_64b3u32 as libc::Ioctl;

#[cfg(not(any(
    target_arch = "mips",
    target_arch = "mips32r6",
    target_arch = "mips64",
    target_arch = "mips64r6",
    target_arch = "powerpc",
    target_arch = "powerpc64",
    target_arch = "sparc",
    target_arch = "sparc64",
)))]
const DRM_IOCTL_MODE_MAP_DUMB: libc::Ioctl = 0xc010_64b3u32 as libc::Ioctl;

/// Persistent `MAP_SHARED` mapping of a DRM dumb buffer.
struct DumbMap {
    ptr: *mut libc::c_void,
    len: usize,
}
impl DumbMap {
    fn map(card: &Card, dumb: &DumbBuffer) -> io::Result<Self> {
        let min_pitch = (dumb.size().0 as usize)
            .checked_mul(4)
            .ok_or_else(|| io::Error::other("invalid dumb buffer width"))?;
        if (dumb.pitch() as usize) < min_pitch {
            return Err(io::Error::other("dumb buffer pitch smaller than row width"));
        }
        let len = (dumb.pitch() as usize)
            .checked_mul(dumb.size().1 as usize)
            .filter(|n| *n > 0 && *n <= isize::MAX as usize)
            .ok_or_else(|| io::Error::other("invalid dumb buffer size"))?;
        let mut req = DrmModeMapDumb {
            handle: u32::from(dumb.handle()),
            pad: 0,
            offset: 0,
        };
        loop {
            let rc =
                unsafe { libc::ioctl(card.file.as_raw_fd(), DRM_IOCTL_MODE_MAP_DUMB, &mut req) };
            if rc == 0 {
                break;
            }
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        #[cfg(all(target_pointer_width = "32", not(target_env = "musl")))]
        let ptr = {
            let offset = libc::off64_t::try_from(req.offset)
                .map_err(|_| io::Error::other("dumb buffer mmap offset out of range"))?;
            unsafe {
                libc::mmap64(
                    std::ptr::null_mut(),
                    len,
                    libc::PROT_READ | libc::PROT_WRITE,
                    libc::MAP_SHARED,
                    card.file.as_raw_fd(),
                    offset,
                )
            }
        };
        #[cfg(not(all(target_pointer_width = "32", not(target_env = "musl"))))]
        let ptr = {
            let offset = libc::off_t::try_from(req.offset)
                .map_err(|_| io::Error::other("dumb buffer mmap offset out of range"))?;
            unsafe {
                libc::mmap(
                    std::ptr::null_mut(),
                    len,
                    libc::PROT_READ | libc::PROT_WRITE,
                    libc::MAP_SHARED,
                    card.file.as_raw_fd(),
                    offset,
                )
            }
        };
        if ptr == libc::MAP_FAILED {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { ptr, len })
    }
    fn as_mut_slice(&mut self) -> &mut [u8] {
        // SAFETY: `ptr` is a valid `MAP_SHARED` mapping of `len` bytes owned
        // exclusively by this `DumbMap` until `Drop` unmaps it.
        unsafe { std::slice::from_raw_parts_mut(self.ptr.cast::<u8>(), self.len) }
    }
}
impl Drop for DumbMap {
    fn drop(&mut self) {
        unsafe {
            libc::munmap(self.ptr, self.len);
        }
    }
}

struct BufferPair {
    map: DumbMap,
    dumb: DumbBuffer,
    fb: framebuffer::Handle,
}

fn copy_damage_rects(
    dst: &mut [u8],
    dst_pitch: usize,
    src: &[u8],
    src_pitch: usize,
    width: u32,
    damage: &[Rect],
) {
    for r in damage {
        if r.width == 0 || r.height == 0 {
            continue;
        }
        if dst_pitch == src_pitch && r.x == 0 && r.width == width {
            let offset = r.y as usize * src_pitch;
            let len = r.height as usize * src_pitch;
            dst[offset..offset + len].copy_from_slice(&src[offset..offset + len]);
        } else {
            let x_bytes = r.x as usize * 4;
            let row_bytes = r.width as usize * 4;
            for y in r.y..r.y + r.height {
                let source = y as usize * src_pitch + x_bytes;
                let dest = y as usize * dst_pitch + x_bytes;
                dst[dest..dest + row_bytes].copy_from_slice(&src[source..source + row_bytes]);
            }
        }
    }
}
pub struct NativeScanout {
    card: Option<Rc<Card>>,
    buffers: Vec<BufferPair>,
    old: crtc::Info,
    connectors: Vec<connector::Handle>,
    size: [u32; 2],
    queue: Option<Rc<FlipQueue>>,
}
/// A completed flip on this output, in the kernel's CLOCK_MONOTONIC domain.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FlipSample {
    pub sequence: u32,
    pub timestamp: Duration,
}

/// Feedback from a successful submission, paired with the flip it replaced.
#[derive(Clone, Copy, Debug)]
pub struct FlipSubmission {
    pub previous: Option<FlipSample>,
    pub reuse_wait: Duration,
}

#[derive(Clone, Copy)]
enum Status {
    Idle,
    Pending(Option<FlipSubmission>),
    Stopped,
}

/// Host handle for one CRTC. At most one flip can own its private buffers.
/// The handle does not keep the card or the display alive.
pub struct FlipQueue {
    card: Weak<Card>,
    crtc: crtc::Handle,
    status: Cell<Status>,
}

impl FlipQueue {
    /// Complete the outstanding flip once, even before the staging token's
    /// `wait`. This discards any unread submission feedback for that flip.
    pub fn drain(&self) -> io::Result<Option<FlipSample>> {
        match self.status.get() {
            Status::Idle => return Ok(None),
            Status::Stopped => return Err(io::Error::other("display stopped")),
            Status::Pending(_) => {}
        }
        // Never retry a wait that might have consumed the event.
        self.status.set(Status::Stopped);
        let card = self
            .card
            .upgrade()
            .ok_or_else(|| io::Error::other("display stopped"))?;
        let sample = card.wait_for(self.crtc)?;
        self.status.set(Status::Idle);
        Ok(Some(sample))
    }

    /// Take the outstanding flip's submission data once without waiting for it.
    pub fn take_submission(&self) -> Option<FlipSubmission> {
        let Status::Pending(Some(submission)) = self.status.get() else {
            return None;
        };
        self.status.set(Status::Pending(None));
        Some(submission)
    }
}

fn monotonic_timestamps(capability: io::Result<u64>) -> io::Result<bool> {
    match capability {
        Ok(value) => Ok(value != 0),
        Err(e)
            if matches!(
                e.raw_os_error(),
                Some(libc::EINVAL | libc::ENOTTY | libc::EOPNOTSUPP)
            ) =>
        {
            Ok(false)
        }
        Err(e) => Err(e),
    }
}

impl Display<NativeScanout> {
    /// Enable before the first flush. `DisplayOutput::wait` then completes
    /// CPU staging only. Runtime presentation can return before scanout.
    /// Drain on idle ticks and before shutdown to observe final flip errors.
    /// Returns `None` if the driver lacks monotonic timestamps.
    pub fn enable_pipelined_flips(&mut self) -> io::Result<Option<Rc<FlipQueue>>> {
        let scanout = &mut self.backend;
        if let Some(queue) = &scanout.queue {
            return Ok(Some(queue.clone()));
        }
        if self.pending.is_some() {
            return Err(io::Error::other("outstanding staging token"));
        }
        let card = scanout
            .card
            .as_ref()
            .ok_or_else(|| io::Error::other("display stopped"))?;
        if !monotonic_timestamps(
            card.get_driver_capability(drm::DriverCapability::MonotonicTimestamp),
        )? {
            return Ok(None);
        }
        let queue = Rc::new(FlipQueue {
            card: Rc::downgrade(card),
            crtc: scanout.old.handle(),
            status: Cell::new(Status::Idle),
        });
        scanout.queue = Some(queue.clone());
        Ok(Some(queue))
    }
}

/// An output to open: the connector's name as the kernel spells it in
/// /sys/class/drm (`DSI-1`, `HDMI-A-1`), or the first connected connector
/// with a mode of `size`, and the surface it presents.
pub struct Output<'a> {
    pub connector: Option<&'a str>,
    pub size: [u32; 2],
    pub role: DisplayRole,
}
fn connector_name(info: &connector::Info) -> String {
    format!("{}-{}", info.interface().as_str(), info.interface_id())
}
/// A connector, its CRTC and the mode of the requested size.
pub struct Selection {
    pub connector: connector::Handle,
    pub crtc: crtc::Handle,
    pub mode: drm::control::Mode,
}
/// The connector named `name` (or the first connected one) with a mode of
/// `size`, driven by its encoder's current CRTC or a possible CRTC that is
/// not in `taken`.
pub fn select_output(
    card: &impl ControlDevice,
    size: [u32; 2],
    name: Option<&str>,
    taken: &[crtc::Handle],
) -> io::Result<Selection> {
    let resources = card.resource_handles()?;
    for handle in resources.connectors() {
        let connector = card.get_connector(*handle, true)?;
        if name.is_some_and(|name| connector_name(&connector) != name)
            || connector.state() != connector::State::Connected
        {
            continue;
        }
        let Some(mode) = connector.modes().iter().copied().find(|m| {
            let (w, h) = m.size();
            [u32::from(w), u32::from(h)] == size
        }) else {
            continue;
        };
        for encoder in connector.encoders() {
            let encoder = card.get_encoder(*encoder)?;
            let free = |crtc: &crtc::Handle| !taken.contains(crtc);
            if let Some(crtc) = encoder.crtc().filter(free).or_else(|| {
                resources
                    .filter_crtcs(encoder.possible_crtcs())
                    .into_iter()
                    .find(free)
            }) {
                return Ok(Selection {
                    connector: *handle,
                    crtc,
                    mode,
                });
            }
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        match name {
            Some(name) => format!("connector {name} is absent, disconnected, has no mode of the profile's size or no free CRTC"),
            None => "no connected DRM mode matches the profile".into(),
        },
    ))
}
impl NativeScanout {
    fn create(
        card: Rc<Card>,
        size: [u32; 2],
        name: Option<&str>,
        taken: &[crtc::Handle],
    ) -> io::Result<Self> {
        let resources = card.resource_handles()?;
        let Selection {
            connector,
            crtc,
            mode,
        } = select_output(&*card, size, name, taken)?;
        let old = card.get_crtc(crtc)?;
        let mut old_connectors = Vec::new();
        for handle in resources.connectors() {
            let c = card.get_connector(*handle, true)?;
            if c.current_encoder()
                .and_then(|e| card.get_encoder(e).ok())
                .and_then(|e| e.crtc())
                == Some(crtc)
            {
                old_connectors.push(*handle);
            }
        }
        let mut output = Self {
            card: Some(card),
            buffers: Vec::new(),
            old,
            connectors: old_connectors,
            size,
            queue: None,
        };
        for _ in 0..2 {
            let card = output.card.as_ref().unwrap();
            let dumb = card.create_dumb_buffer((size[0], size[1]), DrmFourcc::Xrgb8888, 32)?;
            let fb = match card.add_framebuffer(&dumb, 24, 32) {
                Ok(fb) => fb,
                Err(error) => {
                    let _ = card.destroy_dumb_buffer(dumb);
                    return Err(error);
                }
            };
            let mut map = match DumbMap::map(card, &dumb) {
                Ok(map) => map,
                Err(error) => {
                    let _ = card.destroy_framebuffer(fb);
                    let _ = card.destroy_dumb_buffer(dumb);
                    return Err(error);
                }
            };
            map.as_mut_slice().fill(0);
            output.buffers.push(BufferPair { map, dumb, fb });
        }
        output.card.as_ref().unwrap().set_crtc(
            crtc,
            Some(output.buffers[0].fb),
            (0, 0),
            &[connector],
            Some(mode),
        )?;
        Ok(output)
    }
}
fn take_completed<T: PartialEq>(
    completed: &mut Vec<(T, FlipSample)>,
    crtc: T,
) -> Option<FlipSample> {
    let index = completed.iter().position(|(id, _)| *id == crtc)?;
    Some(completed.swap_remove(index).1)
}
impl Card {
    fn wait_for(&self, crtc: crtc::Handle) -> io::Result<FlipSample> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(sample) = take_completed(&mut self.completed.borrow_mut(), crtc) {
                return Ok(sample);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "DRM page flip did not complete",
                ));
            }
            let mut descriptor = libc::pollfd {
                fd: self.file.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            let ready = unsafe {
                libc::poll(
                    &mut descriptor,
                    1,
                    remaining.as_millis().min(i32::MAX as u128) as i32,
                )
            };
            if ready < 0 {
                let e = io::Error::last_os_error();
                if e.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(e);
            }
            if ready == 0 {
                continue;
            }
            if descriptor.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) != 0 {
                return Err(io::Error::other("DRM disconnected"));
            }
            for event in self.receive_events()? {
                if let Event::PageFlip(event) = event {
                    self.completed.borrow_mut().push((
                        event.crtc,
                        FlipSample {
                            sequence: event.frame,
                            timestamp: event.duration,
                        },
                    ));
                }
            }
        }
    }
}
impl Scanout for NativeScanout {
    fn present(&mut self, slot: usize, pixels: &[u8], damage: &[Rect]) -> io::Result<()> {
        let card = self
            .card
            .as_ref()
            .ok_or_else(|| io::Error::other("display stopped"))?;
        let pair = self
            .buffers
            .get_mut(slot)
            .ok_or_else(|| io::Error::other("unknown scanout slot"))?;
        // The old front buffer is writable only after the previous event.
        let reuse = if let Some(queue) = &self.queue {
            let start = Instant::now();
            let previous = queue.drain()?;
            let submission = FlipSubmission {
                previous,
                reuse_wait: start.elapsed(),
            };
            Some((queue, submission))
        } else {
            None
        };
        let pitch = pair.dumb.pitch() as usize;
        let source_pitch = self.size[0] as usize * 4;
        copy_damage_rects(
            pair.map.as_mut_slice(),
            pitch,
            pixels,
            source_pitch,
            self.size[0],
            damage,
        );
        card.page_flip(self.old.handle(), pair.fb, PageFlipFlags::EVENT, None)?;
        if let Some((queue, submission)) = reuse {
            queue.status.set(Status::Pending(Some(submission)));
        }
        Ok(())
    }
    fn wait(&mut self) -> io::Result<()> {
        // Display owns and validates the staging token. The host may already
        // have drained this flip between flush and wait.
        if let Some(queue) = &self.queue {
            if matches!(queue.status.get(), Status::Stopped) {
                return Err(io::Error::other("display stopped"));
            }
        } else {
            let card = self
                .card
                .as_ref()
                .ok_or_else(|| io::Error::other("display stopped"))?;
            card.wait_for(self.old.handle())?;
        }
        Ok(())
    }
    fn stop(&mut self) {
        let Some(card) = self.card.take() else {
            return;
        };
        if let Some(queue) = self.queue.take() {
            if !std::thread::panicking() {
                let _ = queue.drain();
            }
            queue.status.set(Status::Stopped);
        }
        // Restore or disable scanout before dropping our handles. If both fail
        // (e.g. unplug), KMS retains kernel references to any scanned-out BO.
        // Neither BO ever aliases the runtime's CPU staging allocations.
        if card
            .set_crtc(
                self.old.handle(),
                self.old.framebuffer(),
                self.old.position(),
                &self.connectors,
                self.old.mode(),
            )
            .is_err()
        {
            let _ = card.set_crtc(self.old.handle(), None, (0, 0), &[], None);
        }
        for pair in self.buffers.drain(..) {
            drop(pair.map);
            let _ = card.destroy_framebuffer(pair.fb);
            let _ = card.destroy_dumb_buffer(pair.dumb);
        }
        card.completed
            .borrow_mut()
            .retain(|(c, _)| *c != self.old.handle());
    }
}
impl Drop for NativeScanout {
    fn drop(&mut self) {
        self.stop();
    }
}
fn open_card(path: impl AsRef<Path>) -> io::Result<Rc<Card>> {
    if cfg!(target_endian = "big") {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "ARGB staging requires little-endian scanout",
        ));
    }
    Ok(Rc::new(Card {
        file: OpenOptions::new().read(true).write(true).open(path)?,
        completed: RefCell::new(Vec::new()),
    }))
}
pub fn open(path: impl AsRef<Path>, size: [u32; 2]) -> io::Result<Display<NativeScanout>> {
    Display::new(
        NativeScanout::create(open_card(path)?, size, None, &[])?,
        size,
    )
}
/// Opens several outputs of one card, each on its own CRTC, in order.
pub fn open_outputs(
    path: impl AsRef<Path>,
    outputs: &[Output<'_>],
) -> io::Result<Vec<Display<NativeScanout>>> {
    let card = open_card(path)?;
    let mut taken = Vec::new();
    let mut displays = Vec::with_capacity(outputs.len());
    for output in outputs {
        let scanout = NativeScanout::create(card.clone(), output.size, output.connector, &taken)?;
        taken.push(scanout.old.handle());
        displays.push(Display::new(scanout, output.size)?.with_role(output.role));
    }
    Ok(displays)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_for_one_output_preserves_the_other_outputs_timestamp() {
        let a = FlipSample {
            sequence: 91,
            timestamp: Duration::from_millis(72),
        };
        let b = FlipSample {
            sequence: 8,
            timestamp: Duration::from_millis(94),
        };
        let mut events = vec![(2, a), (1, b)];
        assert_eq!(take_completed(&mut events, 1), Some(b));
        assert_eq!(take_completed(&mut events, 1), None);
        assert_eq!(take_completed(&mut events, 2), Some(a));
    }

    #[test]
    fn draining_a_final_flip_consumes_one_event_and_disconnect_is_terminal() {
        let crtc = drm::control::from_u32(1).unwrap();
        let sample = FlipSample {
            sequence: 12,
            timestamp: Duration::from_millis(64),
        };
        let card = Rc::new(Card {
            file: File::open("/dev/null").unwrap(),
            completed: RefCell::new(vec![(crtc, sample)]),
        });
        let queue = FlipQueue {
            card: Rc::downgrade(&card),
            crtc,
            status: Cell::new(Status::Pending(Some(FlipSubmission {
                previous: None,
                reuse_wait: Duration::ZERO,
            }))),
        };
        assert_eq!(queue.drain().unwrap(), Some(sample));
        assert!(queue.take_submission().is_none());
        assert_eq!(queue.drain().unwrap(), None);
        queue.status.set(Status::Pending(None));
        drop(card);
        assert!(queue.drain().is_err());
        assert!(queue.drain().is_err());
    }

    #[test]
    fn only_unsupported_timestamp_queries_fall_back_to_synchronous_flips() {
        assert!(monotonic_timestamps(Ok(1)).unwrap());
        assert!(!monotonic_timestamps(Ok(0)).unwrap());
        for errno in [libc::EINVAL, libc::ENOTTY, libc::EOPNOTSUPP] {
            assert!(!monotonic_timestamps(Err(io::Error::from_raw_os_error(errno))).unwrap());
        }
        let failed = monotonic_timestamps(Err(io::Error::from_raw_os_error(libc::EIO)));
        assert_eq!(failed.unwrap_err().raw_os_error(), Some(libc::EIO));
    }

    #[test]
    fn drm_mode_map_dumb_layout_matches_uapi() {
        assert_eq!(size_of::<DrmModeMapDumb>(), 16);
        assert_eq!(std::mem::offset_of!(DrmModeMapDumb, handle), 0);
        assert_eq!(std::mem::offset_of!(DrmModeMapDumb, pad), 4);
        assert_eq!(std::mem::offset_of!(DrmModeMapDumb, offset), 8);
    }

    #[test]
    fn copy_damage_rects_handles_full_width_and_strided_subrects() {
        let width = 4u32;
        let height = 4u32;
        let src_pitch = width as usize * 4;
        let src: Vec<u8> = (0..(height as usize * src_pitch))
            .map(|i| (i as u8).wrapping_add(1))
            .collect();

        // Contiguous fast path: dst_pitch == src_pitch, full-width band (rows 1..3).
        let mut dst = vec![0xaa; height as usize * src_pitch];
        copy_damage_rects(
            &mut dst,
            src_pitch,
            &src,
            src_pitch,
            width,
            &[Rect::new(0, 1, width, 2)],
        );
        assert_eq!(&dst[..src_pitch], &vec![0xaa; src_pitch]);
        assert_eq!(
            &dst[src_pitch..3 * src_pitch],
            &src[src_pitch..3 * src_pitch]
        );
        assert_eq!(&dst[3 * src_pitch..], &vec![0xaa; src_pitch]);

        // Padded scanout stride: dst_pitch > src_pitch must preserve stride padding
        // for both sub-rects and full-width rects.
        let dst_pitch = src_pitch + 8;
        let mut padded = vec![0x55; height as usize * dst_pitch];
        copy_damage_rects(
            &mut padded,
            dst_pitch,
            &src,
            src_pitch,
            width,
            &[Rect::new(1, 0, 2, 2), Rect::new(0, 3, width, 1)],
        );
        for y in 0..height as usize {
            assert_eq!(
                &padded[y * dst_pitch + src_pitch..(y + 1) * dst_pitch],
                &[0x55; 8]
            );
        }
        for y in 0..2usize {
            assert_eq!(&padded[y * dst_pitch..y * dst_pitch + 4], &[0x55; 4]);
            assert_eq!(
                &padded[y * dst_pitch + 4..y * dst_pitch + 12],
                &src[y * src_pitch + 4..y * src_pitch + 12]
            );
            assert_eq!(&padded[y * dst_pitch + 12..y * dst_pitch + 16], &[0x55; 4]);
        }
        assert_eq!(
            &padded[2 * dst_pitch..2 * dst_pitch + src_pitch],
            &vec![0x55; src_pitch]
        );
        assert_eq!(
            &padded[3 * dst_pitch..3 * dst_pitch + src_pitch],
            &src[3 * src_pitch..4 * src_pitch]
        );
    }
}
