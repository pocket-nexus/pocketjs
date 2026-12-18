//! PSPLINK-only acceptance run. Production builds have no test inputs,
//! capture code or host0 dependency. No file I/O during a sample window.
use alloc::{format, string::String, vec, vec::Vec};
use pocket_cruise::Session;
use pocketjs_psp::{arena, frame, host, psp::sys, Runtime};

type Row = [u32; 32];
const WINDOW: usize = 1800;
const CROSS: u32 = 0x4000;
const SQUARE: u32 = 0x8000;
const TRIANGLE: u32 = 0x1000;
const CIRCLE: u32 = 0x2000;
const START: u32 = 8;
const SELECT: u32 = 1;
const L: u32 = 0x100;
const R: u32 = 0x200;

const UP: u32 = 0x10;
const RIGHT: u32 = 0x20;
const DOWN: u32 = 0x40;
const LEFT: u32 = 0x80;

pub struct Verify {
    index: u32,
    start: u64,
    samples: Vec<Row>,
    red: bool,
    done: bool,
    switch: bool,
    corner: Option<String>,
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
            switch: false,
            corner: None,
        }
    }

    // Capture five fixed positions per turn, independent of host0 latency.
    // The second frame at each position includes the updated PocketJS UI.
    fn inspect_corners(&mut self, session: &mut Session<'_>) {
        self.corner = None;
        let slot = match self.index {
            64..=83 => self.index - 64,
            312..=331 if session.frame().city_index != 0 => self.index - 312,
            84 | 332 => return session.seek(0),
            _ => return,
        };
        let f = session.frame();
        let right = slot < 10;
        let Some(sign) = f
            .city
            .signs
            .iter()
            .find(|s| (s.angle > 0) == right && (78..=100).contains(&s.angle.unsigned_abs()))
        else {
            return;
        };
        let step = (slot % 10 / 2) as usize;
        let at = sign.at as i32 + [-3, -1, 0, 1, 5][step];
        if slot % 2 == 1 {
            let side = if right { "right" } else { "left" };
            self.corner = Some(format!("host0:/turn-{}-{side}-{step}.raw\0", f.city_index));
        }
        session.seek(at.rem_euclid(f.city.road.len() as i32) as usize);
    }

    pub fn buttons(&mut self, raw: u32, session: &mut Session<'_>) -> u32 {
        self.start = host::now_us();
        if self.index <= 332 {
            self.inspect_corners(session);
        }
        // Single down edges reach the same PocketJS handlers as the pad.
        if core::mem::take(&mut self.switch) {
            return RIGHT;
        }
        match self.index {
            90 | 259 | 335 | 455 => UP,
            110 | 155 | 256 => DOWN,
            135 => TRIANGLE,
            185 => TRIANGLE,
            263 | 277 | 360 | 385 => SQUARE,
            287 => RIGHT,
            434 => LEFT,
            470 | 480 | 490 => CIRCLE,
            503 | 535 => SELECT,
            542 | 587 => START,
            550 => R,
            570 => L,
            157 | 161 | 251 | 592 | 596 => CROSS,
            0..=599 => 0,
            _ => raw,
        }
    }

    pub unsafe fn record(
        &mut self,
        runtime: &mut Runtime,
        f: &pocket_cruise::Frame,
        stats: crate::scene::Stats,
    ) {
        if self.done {
            return;
        }
        let t = runtime.frame_timing();
        let memory = arena::stats();
        let mut row: Row = [0; 32];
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
        row[26..].copy_from_slice(&stats.stages);
        row[9..26].copy_from_slice(&[
            stats.vertices,
            stats.batches,
            stats.tiles,
            stats.labels,
            f.distance as u32,
            f.leg as u32,
            f.lap,
            f.prefs.rate as u32,
            u32::from(f.prefs.night)
                | (u32::from(f.prefs.overview) << 1)
                | ((f.prefs.zoom as u32) << 2)
                | (u32::from(f.prefs.english) << 4)
                | ((f.prefs.camera as u32) << 5)
                | (u32::from(f.prefs.paused) << 7)
                | (u32::from(f.prefs.help) << 8),
            f.speed(),
            libm::ceilf(f.wait) as u32,
            stats.triangles,
            stats.cars,
            f.city_index as u32,
            f.at as u32,
            stats.road_us,
            stats.map_us,
        ]);
        let photo: Option<&[u8]> = match self.index {
            60 => Some(b"host0:/day.raw\0"),
            100 => Some(b"host0:/english.raw\0"),
            126 => Some(b"host0:/angle.raw\0"),
            148 => Some(b"host0:/night.raw\0"),
            176 => Some(b"host0:/orbit.raw\0"),
            191 => Some(b"host0:/side.raw\0"),
            218 => Some(b"host0:/front.raw\0"),
            240 => Some(b"host0:/forward.raw\0"),
            270 => Some(b"host0:/city.raw\0"),
            310 => Some(b"host0:/japan.raw\0"),
            349 => Some(b"host0:/japan-en.raw\0"),
            372 => Some(b"host0:/japan-city.raw\0"),
            446 => Some(b"host0:/return.raw\0"),
            485 => Some(b"host0:/zoom.raw\0"),
            525 => Some(b"host0:/help.raw\0"),
            563 => Some(b"host0:/paused.raw\0"),
            _ if !self.red && row[19] > 0 && self.index > 590 => {
                self.red = true;
                Some(b"host0:/stop.raw\0")
            }
            _ => None,
        };
        if let Some(path) = photo.or_else(|| self.corner.as_deref().map(str::as_bytes)) {
            runtime.complete().unwrap();
            let mut rgba = vec![0; 512 * 272 * 4];
            assert!(host::read_display_rows_rgba(0, 272, &mut rgba));
            write(path, &rgba, false);
        }
        self.samples.push(row);
        self.index += 1;
        if self.index > 600 && f.lap >= 2 {
            self.done = f.city_index + 1 == f.city_count;
            self.switch = !self.done;
        }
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
