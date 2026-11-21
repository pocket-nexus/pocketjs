//! The `audio.pcm` module (contracts/spec/audio.ts) on the Brick: up to
//! four guest streams, each a stereo ring at its source rate (mono doubled at
//! write), mixed to 44.1 kHz s16 stereo for the output device. The device
//! pulls `mix` on its own clock; the guest's ops and `poll` run on the main
//! thread. `poll` turns state into the contract's events by diffing, slot by
//! slot: ended, underrun, then credit when the free space changed. Same
//! scheme as platforms/psp/audio/src/streams.rs.
use pocket_spec::audio as spec;
use rquickjs::{ArrayBuffer, Ctx, Function, Object};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard},
};

struct Stream {
    generation: u32,
    channels: usize,
    /// Output frames per source frame: 44100 / rate.
    factor: i32,
    ring: VecDeque<[i16; 2]>,
    playing: bool,
    volume: f32,
    /// endStream came: when the ring drains, pause and report `ended`.
    ending: bool,
    starved: bool,
    underrun_edge: bool,
    ended_edge: bool,
    /// The free space the last credit event reported.
    reported_free: usize,
    /// Linear interpolation between two source frames.
    prev: [i32; 2],
    next: [i32; 2],
    phase: i32,
}

#[derive(Default)]
pub struct Mixer {
    slots: [Option<Stream>; spec::MAX_STREAMS],
    generations: [u32; spec::MAX_STREAMS],
}

impl Mixer {
    pub fn new() -> Self {
        Self::default()
    }
    fn stream(&mut self, handle: i32) -> Option<&mut Stream> {
        let slot = (handle & 7) as usize;
        let stream = self.slots.get_mut(slot)?.as_mut()?;
        (handle >= 0 && stream.generation == (handle >> 3) as u32).then_some(stream)
    }
    /// A handle, or -1 for a rate outside `RATES`, a channel count outside
    /// 1..=2, or four live streams.
    pub fn create_stream(&mut self, rate: u32, channels: u32) -> i32 {
        let factor = match rate {
            44100 => 1,
            22050 => 2,
            11025 => 4,
            _ => return -1,
        };
        if !(1..=spec::MAX_CHANNELS).contains(&channels) {
            return -1;
        }
        let Some(slot) = self.slots.iter().position(Option::is_none) else {
            return -1;
        };
        let generation = (self.generations[slot] + 1) & 0x0fff_ffff;
        self.generations[slot] = generation;
        self.slots[slot] = Some(Stream {
            generation,
            channels: channels as usize,
            factor,
            ring: VecDeque::with_capacity(spec::RING_FRAMES),
            playing: false,
            volume: 1.0,
            ending: false,
            starved: false,
            underrun_edge: false,
            ended_edge: false,
            reported_free: spec::RING_FRAMES,
            prev: [0; 2],
            next: [0; 2],
            phase: 0,
        });
        (generation << 3 | slot as u32) as i32
    }
    pub fn destroy_stream(&mut self, handle: i32) {
        if self.stream(handle).is_some() {
            self.slots[(handle & 7) as usize] = None;
        }
    }
    /// Copies interleaved s16 LE frames into the ring; returns the frames
    /// accepted (at most the free space; 0 for an unknown handle).
    pub fn write_pcm_le(&mut self, handle: i32, bytes: &[u8]) -> i32 {
        let Some(s) = self.stream(handle) else {
            return 0;
        };
        let sample = |i: usize| i16::from_le_bytes([bytes[i * 2], bytes[i * 2 + 1]]);
        let frames = (bytes.len() / 2 / s.channels).min(spec::RING_FRAMES - s.ring.len());
        for f in 0..frames {
            let left = sample(f * s.channels);
            let right = sample(f * s.channels + s.channels - 1);
            s.ring.push_back([left, right]);
        }
        frames as i32
    }
    pub fn play(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.playing = true;
        }
    }
    pub fn pause(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.playing = false;
        }
    }
    pub fn stop(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.playing = false;
            s.ending = false;
            s.starved = false;
            s.ring.clear();
            (s.prev, s.next, s.phase) = ([0; 2], [0; 2], 0);
        }
    }
    pub fn set_volume(&mut self, handle: i32, volume: f64) {
        if let Some(s) = self.stream(handle) {
            s.volume = if volume.is_nan() {
                0.0
            } else {
                volume.clamp(0.0, 1.0) as f32
            };
        }
    }
    pub fn end_stream(&mut self, handle: i32) {
        if let Some(s) = self.stream(handle) {
            s.ending = true;
        }
    }
    /// One queued event as JSON, or None when nothing changed.
    pub fn poll(&mut self) -> Option<String> {
        for (slot, s) in self.slots.iter_mut().enumerate() {
            let Some(s) = s else { continue };
            let h = s.generation << 3 | slot as u32;
            if std::mem::take(&mut s.ended_edge) {
                return Some(format!(r#"{{"t":"ended","h":{h}}}"#));
            }
            if std::mem::take(&mut s.underrun_edge) {
                return Some(format!(r#"{{"t":"underrun","h":{h}}}"#));
            }
            let free = spec::RING_FRAMES - s.ring.len();
            if free != s.reported_free {
                s.reported_free = free;
                return Some(format!(r#"{{"t":"credit","h":{h},"free":{free}}}"#));
            }
        }
        None
    }
    /// Fills `out` (interleaved stereo at 44.1 kHz) with the playing streams.
    pub fn mix(&mut self, out: &mut [i16]) {
        for frame in out.as_chunks_mut::<2>().0 {
            let mut sum = [0i32; 2];
            for s in self.slots.iter_mut().flatten().filter(|s| s.playing) {
                if s.phase == 0 {
                    s.prev = s.next;
                    match s.ring.pop_front() {
                        Some([l, r]) => {
                            s.next = [l as i32, r as i32];
                            s.starved = false;
                        }
                        None if s.ending => {
                            (s.playing, s.ending, s.ended_edge) = (false, false, true);
                            (s.prev, s.next) = ([0; 2], [0; 2]);
                            continue;
                        }
                        None => {
                            s.underrun_edge |= !s.starved;
                            s.starved = true;
                            s.next = [0; 2];
                        }
                    }
                }
                for (c, total) in sum.iter_mut().enumerate() {
                    let v = s.prev[c] + (s.next[c] - s.prev[c]) * s.phase / s.factor;
                    *total += (v as f32 * s.volume) as i32;
                }
                s.phase = (s.phase + 1) % s.factor;
            }
            for (o, v) in frame.iter_mut().zip(sum) {
                *o = v.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
            }
        }
    }
}

type HandleOp = fn(&mut Mixer, i32);

fn lock(mixer: &Mutex<Mixer>) -> MutexGuard<'_, Mixer> {
    // ponytail: a panic mid-op poisons the lock; the ops keep the state as it is
    mixer
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Opens the output device for a mixer.
pub type Opener<D> = Box<dyn Fn(Arc<Mutex<Mixer>>) -> std::io::Result<D>>;

/// The `audio` namespace's state: the mixer, and the output device that the
/// first createStream opens. An app that never makes a stream opens none.
pub struct Audio<D> {
    mixer: Arc<Mutex<Mixer>>,
    open: Opener<D>,
    /// Unset until the first createStream; then the device, or None when it
    /// failed to open (not retried).
    device: std::cell::OnceCell<Option<D>>,
}
impl<D> Audio<D> {
    pub fn new(open: Opener<D>) -> Self {
        Self {
            mixer: Arc::new(Mutex::new(Mixer::new())),
            open,
            device: std::cell::OnceCell::new(),
        }
    }
    /// Whether the device is open, opening it on the first call.
    fn ready(&self) -> bool {
        self.device
            .get_or_init(|| match (self.open)(self.mixer.clone()) {
                Ok(device) => Some(device),
                Err(e) => {
                    eprintln!("audio: unavailable: {e}");
                    None
                }
            })
            .is_some()
    }
}

/// Sets `globalThis.audio`: the contract's playback ops over `audio`'s mixer.
pub fn mount<D: 'static>(ctx: &Ctx<'_>, state: std::rc::Rc<Audio<D>>) -> rquickjs::Result<()> {
    let audio = Object::new(ctx.clone())?;
    let mixer = state.mixer.clone();
    let create = move |rate: f64, channels: f64| {
        if !state.ready() {
            return -1;
        }
        lock(&state.mixer).create_stream(rate as u32, channels as u32)
    };
    audio.set("createStream", Function::new(ctx.clone(), create)?)?;
    let m = mixer.clone();
    let write = move |handle: i32, pcm: ArrayBuffer<'_>| {
        // SAFETY: no JavaScript runs while the borrowed bytes are copied.
        unsafe { pcm.as_bytes() }.map_or(0, |bytes| lock(&m).write_pcm_le(handle, bytes))
    };
    audio.set("writePcm", Function::new(ctx.clone(), write)?)?;
    let m = mixer.clone();
    let volume = move |handle: i32, volume: f64| lock(&m).set_volume(handle, volume);
    audio.set("setVolume", Function::new(ctx.clone(), volume)?)?;
    let m = mixer.clone();
    audio.set("poll", Function::new(ctx.clone(), move || lock(&m).poll())?)?;
    let ops: [(&str, HandleOp); 5] = [
        ("destroyStream", Mixer::destroy_stream),
        ("play", Mixer::play),
        ("pause", Mixer::pause),
        ("stop", Mixer::stop),
        ("endStream", Mixer::end_stream),
    ];
    for (name, op) in ops {
        let m = mixer.clone();
        audio.set(
            name,
            Function::new(ctx.clone(), move |handle: i32| op(&mut lock(&m), handle))?,
        )?;
    }
    ctx.globals().set("audio", audio)
}

/// SDL2 audio output: 44.1 kHz s16 stereo; SDL converts to the device's format.
#[cfg(target_os = "linux")]
pub use device::open;
#[cfg(target_os = "linux")]
mod device {
    use super::Mixer;
    use std::{
        ffi::{c_char, c_int, c_void, CStr},
        io, ptr,
        sync::{Arc, Mutex},
    };
    const SDL_INIT_AUDIO: u32 = 0x10;
    const AUDIO_S16LSB: u16 = 0x8010;
    type Callback = unsafe extern "C" fn(*mut c_void, *mut u8, c_int);
    #[repr(C)]
    struct AudioSpec {
        freq: c_int,
        format: u16,
        channels: u8,
        silence: u8,
        samples: u16,
        padding: u16,
        size: u32,
        callback: Option<Callback>,
        userdata: *mut c_void,
    }
    // Linked by build.rs.
    unsafe extern "C" {
        fn SDL_InitSubSystem(flags: u32) -> c_int;
        fn SDL_QuitSubSystem(flags: u32);
        fn SDL_GetError() -> *const c_char;
        fn SDL_GetCurrentAudioDriver() -> *const c_char;
        fn SDL_OpenAudioDevice(
            device: *const c_char,
            iscapture: c_int,
            desired: *const AudioSpec,
            obtained: *mut AudioSpec,
            allowed_changes: c_int,
        ) -> u32;
        fn SDL_PauseAudioDevice(device: u32, pause_on: c_int);
        fn SDL_CloseAudioDevice(device: u32);
    }
    fn text(raw: *const c_char) -> String {
        if raw.is_null() {
            return "?".into();
        }
        unsafe { CStr::from_ptr(raw) }
            .to_string_lossy()
            .into_owned()
    }
    /// SDL's audio thread: mix into the device buffer; silence if a panic
    /// poisoned the mixer.
    /// SDL's audio thread, once: real-time round robin. TrimUI's SDL leaves it
    /// at nice 0 under the normal scheduler (it sets neither nice -20 nor
    /// SCHED_RR, hint or not), and the program's busy main thread then delays
    /// it past the ALSA buffer: underruns. It blocks in ALSA writes between
    /// buffers, so it cannot starve the other threads.
    fn realtime() {
        static DONE: std::sync::Once = std::sync::Once::new();
        DONE.call_once(|| {
            let param = libc::sched_param { sched_priority: 5 };
            if unsafe { libc::sched_setscheduler(0, libc::SCHED_RR, &param) } != 0 {
                eprintln!(
                    "audio: thread stays at normal priority: {}",
                    io::Error::last_os_error()
                );
            }
        });
    }
    unsafe extern "C" fn fill(mixer: *mut c_void, stream: *mut u8, len: c_int) {
        realtime();
        let mixer = unsafe { &*(mixer as *const Mutex<Mixer>) };
        let out = unsafe { std::slice::from_raw_parts_mut(stream.cast::<i16>(), len as usize / 2) };
        match mixer.lock() {
            Ok(mut mixer) => mixer.mix(out),
            Err(_) => out.fill(0),
        }
    }
    /// The open device. Dropping it closes the device (SDL stops the audio
    /// thread) before the mixer reference it lent SDL goes.
    pub struct Device {
        id: u32,
        _mixer: Arc<Mutex<Mixer>>,
    }
    impl Drop for Device {
        fn drop(&mut self) {
            unsafe {
                SDL_CloseAudioDevice(self.id);
                SDL_QuitSubSystem(SDL_INIT_AUDIO);
            }
        }
    }
    pub fn open(mixer: Arc<Mutex<Mixer>>) -> io::Result<Device> {
        let error = || io::Error::other(text(unsafe { SDL_GetError() }));
        if unsafe { SDL_InitSubSystem(SDL_INIT_AUDIO) } != 0 {
            return Err(error());
        }
        let want = AudioSpec {
            freq: 44100,
            format: AUDIO_S16LSB,
            channels: 2,
            silence: 0,
            // 1024 frames (46 ms of ALSA buffer) underran under load on the
            // Brick: SDL's callbacks already arrive up to 44 ms apart when idle
            samples: 2048,
            padding: 0,
            size: 0,
            callback: Some(fill),
            userdata: Arc::as_ptr(&mixer) as *mut c_void,
        };
        let mut have = AudioSpec {
            callback: None,
            userdata: ptr::null_mut(),
            ..want
        };
        let id = unsafe { SDL_OpenAudioDevice(ptr::null(), 0, &want, &mut have, 0) };
        if id == 0 {
            let error = error();
            unsafe { SDL_QuitSubSystem(SDL_INIT_AUDIO) };
            return Err(error);
        }
        unsafe { SDL_PauseAudioDevice(id, 0) };
        eprintln!(
            "audio: SDL {} {} Hz {} ch, {} frames per buffer",
            text(unsafe { SDL_GetCurrentAudioDriver() }),
            have.freq,
            have.channels,
            have.samples
        );
        Ok(Device { id, _mixer: mixer })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pcm(samples: &[i16]) -> Vec<u8> {
        samples.iter().flat_map(|s| s.to_le_bytes()).collect()
    }
    fn credit(h: i32, free: usize) -> Option<String> {
        Some(format!(r#"{{"t":"credit","h":{h},"free":{free}}}"#))
    }
    #[test]
    fn create_stream_accepts_contract_formats_only() {
        let mut m = Mixer::new();
        assert!(m.create_stream(22050, 1) >= 0);
        assert_eq!(m.create_stream(48000, 2), -1);
        assert_eq!(m.create_stream(44100, 3), -1);
        assert_eq!(m.create_stream(44100, 0), -1);
        for _ in 0..3 {
            assert!(m.create_stream(11025, 2) >= 0);
        }
        assert_eq!(m.create_stream(44100, 2), -1, "a fifth live stream");
    }
    #[test]
    fn write_accepts_up_to_ring_space_and_credit_reports_it() {
        let mut m = Mixer::new();
        let h = m.create_stream(22050, 1);
        assert_eq!(m.write_pcm_le(h, &pcm(&[1; 20000])), 16384);
        assert_eq!(m.poll(), credit(h, 0));
        assert_eq!(m.poll(), None);
    }
    #[test]
    fn upsampled_stream_consumes_half_rate_and_scales_volume() {
        let mut m = Mixer::new();
        let h = m.create_stream(22050, 1);
        m.write_pcm_le(h, &pcm(&[10000; 1024]));
        m.set_volume(h, 0.5);
        m.play(h);
        let mut out = vec![1i16; 2048];
        m.mix(&mut out);
        // the first two output frames ramp in from silence (linear interpolation)
        assert!(out[4..].iter().all(|&s| s == 5000), "{:?}", &out[..8]);
        assert_eq!(m.poll(), credit(h, 16384 - 512));
    }
    #[test]
    fn underrun_is_reported_once_per_starved_episode() {
        let mut m = Mixer::new();
        let h = m.create_stream(44100, 2);
        m.play(h);
        let mut out = vec![0i16; 256];
        m.mix(&mut out);
        m.mix(&mut out);
        let underrun = Some(format!(r#"{{"t":"underrun","h":{h}}}"#));
        assert_eq!(m.poll(), underrun);
        assert_eq!(m.poll(), None);
        m.write_pcm_le(h, &pcm(&[1; 64]));
        m.mix(&mut out);
        assert_eq!(m.poll(), underrun);
    }
    #[test]
    fn ended_after_end_stream_and_drain_auto_pauses() {
        let mut m = Mixer::new();
        let h = m.create_stream(44100, 1);
        m.write_pcm_le(h, &pcm(&[1000; 100]));
        m.play(h);
        m.end_stream(h);
        let mut out = vec![0i16; 2048];
        m.mix(&mut out);
        assert_eq!(m.poll(), Some(format!(r#"{{"t":"ended","h":{h}}}"#)));
        m.write_pcm_le(h, &pcm(&[1000; 100]));
        m.mix(&mut out);
        assert!(out.iter().all(|&s| s == 0), "paused after ended");
    }
    #[test]
    fn js_ops_drive_the_mixer() {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        let audio = Rc::new(Audio::new(Box::new(|_| Ok(()))));
        context.with(|ctx| {
            mount(&ctx, audio).unwrap();
            let accepted: i32 = ctx
                .eval("globalThis.h=audio.createStream(22050,1);audio.writePcm(h,new Int16Array(64).buffer)")
                .unwrap();
            assert_eq!(accepted, 64);
            let h: i32 = ctx.eval("h").unwrap();
            let event: String = ctx.eval("audio.poll()").unwrap();
            assert_eq!(event, format!(r#"{{"t":"credit","h":{h},"free":{}}}"#, 16384 - 64));
            let rest = "audio.poll()===undefined&&['destroyStream','play','pause','stop','setVolume','endStream'].every(n=>typeof audio[n]==='function')";
            assert!(ctx.eval::<bool, _>(rest).unwrap());
        });
    }
    use std::{cell::Cell, rc::Rc};
    /// An `audio` namespace whose output opener counts its calls.
    fn counted(works: bool) -> (Rc<Cell<u32>>, Rc<Audio<()>>) {
        let opens = Rc::new(Cell::new(0));
        let counter = opens.clone();
        let open = move |_| {
            counter.set(counter.get() + 1);
            if works {
                Ok(())
            } else {
                Err(std::io::Error::other("no device"))
            }
        };
        (opens, Rc::new(Audio::new(Box::new(open))))
    }
    #[test]
    fn the_output_opens_with_the_first_stream_only() {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        let (opens, audio) = counted(true);
        context.with(|ctx| {
            mount(&ctx, audio).unwrap();
            ctx.eval::<(), _>("audio.poll()").unwrap();
            assert_eq!(
                opens.get(),
                0,
                "an app that never makes a stream opens no device"
            );
            assert!(ctx.eval::<i32, _>("audio.createStream(22050,1)").unwrap() >= 0);
            assert!(ctx.eval::<i32, _>("audio.createStream(44100,2)").unwrap() >= 0);
            assert_eq!(opens.get(), 1);
        });
    }
    #[test]
    fn a_device_that_fails_to_open_refuses_streams_once() {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        let (opens, audio) = counted(false);
        context.with(|ctx| {
            mount(&ctx, audio).unwrap();
            assert_eq!(
                ctx.eval::<i32, _>("audio.createStream(22050,1)").unwrap(),
                -1
            );
            assert_eq!(
                ctx.eval::<i32, _>("audio.createStream(22050,1)").unwrap(),
                -1
            );
            assert_eq!(opens.get(), 1, "not retried every stream");
        });
    }
    #[test]
    fn stale_handle_is_ignored_after_destroy() {
        let mut m = Mixer::new();
        let h1 = m.create_stream(44100, 1);
        m.destroy_stream(h1);
        let h2 = m.create_stream(44100, 1);
        assert_ne!(h1, h2);
        assert_eq!(m.write_pcm_le(h1, &pcm(&[1; 10])), 0);
        assert_eq!(m.write_pcm_le(h2, &pcm(&[1; 10])), 10);
    }
}
