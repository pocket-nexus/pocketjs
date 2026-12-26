use super::*;
use pocket_drivers::{InputClasses, InputSource};
use std::{
    fs::{File, OpenOptions},
    io::Read,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
};
#[repr(C)]
#[derive(Default)]
struct AbsInfo {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}
fn request(number: u8, length: usize) -> libc::c_ulong {
    (2u32 << 30 | (length as u32) << 16 | u32::from(b'E') << 8 | u32::from(number)) as libc::c_ulong
}
fn bits(file: &File, kind: u8) -> io::Result<[u8; 96]> {
    let mut bytes = [0; 96];
    if unsafe {
        libc::ioctl(
            file.as_raw_fd(),
            request(0x20 + kind, bytes.len()),
            bytes.as_mut_ptr(),
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(bytes)
}
fn has(bits: &[u8], bit: usize) -> bool {
    bits.get(bit / 8).is_some_and(|v| v & (1 << (bit % 8)) != 0)
}
fn absolute(file: &File, code: u8) -> Option<AbsInfo> {
    let mut value = AbsInfo::default();
    let status = unsafe {
        libc::ioctl(
            file.as_raw_fd(),
            request(0x40 + code, size_of::<AbsInfo>()),
            &mut value,
        )
    };
    (status >= 0).then_some(value)
}
fn range(file: &File, code: u8) -> Option<AxisRange> {
    let value = absolute(file, code)?;
    (value.maximum > value.minimum).then_some(AxisRange {
        min: value.minimum,
        max: value.maximum,
    })
}
/// EVIOCGMTSLOTS: what the first 16 slots hold for one ABS_MT code.
fn slots(file: &File, code: u32) -> Option<[i32; 16]> {
    #[repr(C)]
    struct Slots {
        code: u32,
        values: [i32; 16],
    }
    let mut state = Slots {
        code,
        values: [0; 16],
    };
    let status = unsafe {
        libc::ioctl(
            file.as_raw_fd(),
            request(0x0a, size_of::<Slots>()),
            &mut state,
        )
    };
    (status >= 0).then_some(state.values)
}
/// Reads the positions the device holds into the decoder.
fn seed(file: &File, multitouch: bool, decoder: &mut Decoder) {
    let multi = multitouch
        .then(|| Some((slots(file, 53)?, slots(file, 54)?, absolute(file, 47)?)))
        .flatten();
    if let Some((x, y, slot)) = multi {
        let positions: [[i32; 2]; 16] = std::array::from_fn(|n| [x[n], y[n]]);
        decoder.seed(slot.value.max(0) as usize, &positions);
    } else if let (Some(x), Some(y)) = (absolute(file, 0), absolute(file, 1)) {
        decoder.seed(0, &[[x.value, y.value]]);
    }
}
pub struct Evdev {
    file: Option<File>,
    decoder: Decoder,
    bytes: EventBytes,
    classes: InputClasses,
    multitouch: bool,
}
impl Evdev {
    pub fn open(
        path: impl AsRef<Path>,
        extent: [u32; 2],
        first_contact: u32,
        count: u32,
    ) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(path)?;
        let events = bits(&file, 0)?;
        let keys = if has(&events, 1) {
            bits(&file, 1)?
        } else {
            [0; 96]
        };
        let absolute = if has(&events, 3) {
            bits(&file, 3)?
        } else {
            [0; 96]
        };
        let relative = if has(&events, 2) {
            bits(&file, 2)?
        } else {
            [0; 96]
        };
        let type_b = has(&absolute, 47);
        let touch = type_b && has(&absolute, 53) && has(&absolute, 54) && has(&absolute, 57)
            || has(&keys, 330) && has(&absolute, 0) && has(&absolute, 1);
        let pointer = has(&relative, 0) && has(&relative, 1);
        let buttons = [
            103, 108, 105, 106, 28, 57, 44, 304, 305, 315, 544, 545, 546, 547,
        ]
        .iter()
        .any(|key| has(&keys, *key))
            || has(&absolute, 16) && has(&absolute, 17);
        let mut classes = InputClasses::NONE;
        if touch {
            classes |= InputClasses::CONTACT;
        }
        if pointer {
            classes |= InputClasses::POINTER;
        }
        if buttons {
            classes |= InputClasses::BUTTONS;
        }
        let codes = if has(&absolute, 53) { [53, 54] } else { [0, 1] };
        let ranges = [
            range(&file, codes[0]).unwrap_or(AxisRange {
                min: 0,
                max: extent[0] as i32 - 1,
            }),
            range(&file, codes[1]).unwrap_or(AxisRange {
                min: 0,
                max: extent[1] as i32 - 1,
            }),
        ];
        let mut decoder = Decoder::new(extent, ranges, first_contact, count)?;
        decoder.pointer_enabled = pointer;
        decoder.accept_multitouch = type_b;
        Ok(Self {
            file: Some(file),
            decoder,
            bytes: EventBytes::new(size_of::<libc::c_long>())?,
            classes,
            multitouch: type_b,
        })
    }
}
impl Evdev {
    /// Routes this device's contacts and pointer to `surface` (0 primary,
    /// 1 auxiliary) with that surface's logical extent.
    pub fn set_surface(&mut self, surface: u32, extent: [u32; 2]) -> io::Result<()> {
        self.decoder.set_surface(surface, extent)
    }
    /// Replaces the default key table for this device (see Decoder::set_keymap).
    pub fn set_keymap(&mut self, keymap: &[(u16, u32)]) {
        self.decoder.set_keymap(keymap);
    }
    /// Reads these absolute axes as sticks (see Decoder::set_sticks): each
    /// evdev code and the Pocket axis it reports, with the range the device
    /// gives for it. A code the device does not report is left out.
    pub fn set_sticks(&mut self, sticks: &[(u16, u32)]) {
        let Some(file) = self.file.as_ref() else {
            return;
        };
        let ranged: Vec<_> = sticks
            .iter()
            .filter_map(|&(code, axis)| {
                u8::try_from(code)
                    .ok()
                    .and_then(|c| range(file, c))
                    .map(|r| (code, axis, r))
            })
            .collect();
        if !ranged.is_empty() {
            self.classes |= InputClasses::AXIS_ABSOLUTE;
        }
        self.decoder.set_sticks(&ranged);
    }
    /// Reads these absolute axes as buttons (see Decoder::set_axis_buttons):
    /// each evdev code and the button mask it presses, with the range the
    /// device gives for it. A code the device does not report is left out.
    pub fn set_axis_buttons(&mut self, buttons: &[(u16, u32)]) {
        let Some(file) = self.file.as_ref() else {
            return;
        };
        let ranged: Vec<_> = buttons
            .iter()
            .filter_map(|&(code, mask)| {
                u8::try_from(code)
                    .ok()
                    .and_then(|c| range(file, c))
                    .map(|r| (code, mask, r))
            })
            .collect();
        self.decoder.set_axis_buttons(&ranged);
    }
}
impl InputSource for Evdev {
    fn classes(&self) -> InputClasses {
        self.classes
    }
    fn poll(&mut self, frame: &mut InputFrameBuilder) {
        // A producer cannot monopolize a logical tick. Unread events stay in the
        // kernel; partial reports remain private until their SYN_REPORT arrives.
        let mut buffer = [0u8; 768];
        for _ in 0..8 {
            if self.decoder.take_stale() {
                if let Some(file) = &self.file {
                    seed(file, self.multitouch, &mut self.decoder);
                }
            }
            let Some(file) = self.file.as_mut() else {
                break;
            };
            match file.read(&mut buffer) {
                Ok(0) => {
                    self.decoder.disconnect();
                    self.file = None;
                    break;
                }
                Ok(n) => self.bytes.feed(&buffer[..n], &mut self.decoder),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(_) => {
                    self.decoder.disconnect();
                    self.file = None;
                    break;
                }
            }
        }
        self.decoder.append(frame);
    }
}
