//! PSPLINK-only acceptance run. Production builds have no test inputs,
//! capture code or host0 dependency. No file I/O during a sample window.
use alloc::{vec, vec::Vec};
use pocketjs_psp::{arena, frame, host, psp::sys, Runtime};

type Row = [u32; 20];
const WINDOW: usize = 1800;
const CROSS: u32 = 0x4000;
const SQUARE: u32 = 0x8000;
const TRIANGLE: u32 = 0x1000;
const CIRCLE: u32 = 0x2000;
const START: u32 = 8;
const SELECT: u32 = 1;
const L: u32 = 0x100;
const R: u32 = 0x200;

extern "C" {
    fn cruise_probe(row: *mut u32);
}

pub struct Verify {
    index: u32,
    start: u64,
    samples: Vec<Row>,
    red: bool,
    done: bool,
}

unsafe fn write(path: &[u8], bytes: &[u8], append: bool) {
    use sys::IoOpenFlags as F;
    let mode = if append { F::APPEND } else { F::TRUNC };
    let fd = sys::sceIoOpen(path.as_ptr(), F::WR_ONLY | F::CREAT | mode, 0o644);
    if fd.0 < 0 {
        frame::halt("Verify: cannot open host0");
    }
    let mut pos = 0;
    while pos < bytes.len() {
        let n = sys::sceIoWrite(fd, bytes[pos..].as_ptr().cast(), bytes.len() - pos);
        if n <= 0 {
            frame::halt("Verify: host0 write failed");
        }
        pos += n as usize;
    }
    sys::sceIoClose(fd);
}

impl Verify {
    pub fn new() -> Self {
        Self {
            index: 0,
            start: 0,
            samples: Vec::with_capacity(WINDOW),
            red: false,
            done: false,
        }
    }

    pub fn buttons(&mut self, raw: u32) -> u32 {
        self.start = host::now_us();
        // Single down edges reach the same PocketJS handlers as the pad.
        match self.index {
            120 | 160 => CROSS,
            200 | 305 => SQUARE,
            250 | 575 => TRIANGLE,
            360 | 580 | 585 => CIRCLE,
            410 | 455 => SELECT,
            465 | 570 => START,
            510 => R,
            540 => L,
            0..=589 => 0,
            _ => raw,
        }
    }

    pub unsafe fn record(&mut self, runtime: &mut Runtime) {
        if self.done {
            return;
        }
        let t = runtime.frame_timing();
        let memory = arena::stats();
        let mut row: Row = [0; 20];
        row[0] = self.index;
        row[1] = self.start as u32;
        row[2] = sys::sceDisplayGetVcount();
        row[3] = t.after_draw.saturating_sub(self.start) as u32;
        row[4] = t
            .after_render
            .saturating_sub(t.after_draw + t.gpu_us + t.present_us) as u32;
        row[5] = t.gpu_us as u32;
        row[6] = t.present_us as u32;
        row[7] = memory.bump_bytes as u32;
        row[8] = memory.capacity_bytes as u32;
        cruise_probe(row.as_mut_ptr().add(9));
        let photo: Option<&[u8]> = match self.index {
            60 => Some(b"host0:/day.raw\0"),
            215 => Some(b"host0:/city.raw\0"),
            269 => Some(b"host0:/city-night.raw\0"),
            326 => Some(b"host0:/night.raw\0"),
            392 => Some(b"host0:/zoom.raw\0"),
            433 => Some(b"host0:/help.raw\0"),
            480 => Some(b"host0:/paused.raw\0"),
            525 => Some(b"host0:/next.raw\0"),
            550 => Some(b"host0:/previous.raw\0"),
            _ if !self.red && row[19] > 0 && self.index > 590 => {
                self.red = true;
                Some(b"host0:/stop.raw\0")
            }
            _ => None,
        };
        if let Some(path) = photo {
            runtime.complete().unwrap();
            let mut rgba = vec![0; 512 * 272 * 4];
            assert!(host::read_display_rows_rgba(0, 272, &mut rgba));
            write(path, &rgba, false);
        }
        self.samples.push(row);
        self.index += 1;
        self.done = self.index > 600 && row[15] >= 2;
        if self.index == 600 || self.samples.len() == WINDOW || self.done {
            let bytes = core::slice::from_raw_parts(
                self.samples.as_ptr().cast(),
                core::mem::size_of_val(self.samples.as_slice()),
            );
            write(b"host0:/cruise.bin\0", bytes, self.index != 600);
            self.samples.clear();
        }
    }
}
