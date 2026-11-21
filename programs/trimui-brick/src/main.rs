//! TrimUI Brick program: one `.pkb` on the Brick's panel, rendered by the GPU
//! (GLES 2 in an SDL2 window) or, with `--cpu`, by the CPU raster on fbdev;
//! the gamepad through evdev with the Brick's key table; `audio.pcm` streams
//! through SDL2 audio. Menu quits back to the launcher (NextUI). Copied from programs/linux-kms; the Brick has no
//! KMS output (`/dev/dri/card0` is the PowerVR GPU), so DRM is not composed.
use pocket_drivers::{Clock, DisplayOutput, InputClasses, InputFrameBuilder, InputSource};
use pocket_linux_hooks::MonotonicClock;
use pocket_runtime::{timing::TickSchedule, Profile, Runtime, RuntimeConfig};
// The JavaScript guest and its package; a MicroTS build (--features aot) links its app.
use pocket_spec::btn;
use std::{
    error::Error,
    io,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
#[cfg(not(feature = "aot"))]
use {
    pocket_guest_rquickjs::RquickjsGuest,
    pocket_linux_hooks::FileSource,
    pocket_package::source::LoadedPackage,
    pocket_runtime::{Guest, GuestEnvironment, GuestFrame, OpContext, RuntimeError},
};
#[cfg(feature = "aot")]
mod aot;
// A MicroTS build mounts no `audio` namespace, so the guest ops go unused.
#[cfg_attr(feature = "aot", allow(dead_code))]
mod audio;
#[cfg(target_os = "linux")]
mod net;
#[cfg(target_os = "linux")]
mod sdl;
#[allow(dead_code)] // The export defines every fact; the program reads some.
mod profile {
    include!(concat!(env!("OUT_DIR"), "/pocket_profile.rs"));
}
#[cfg(not(feature = "aot"))]
const PACKAGE_LIMIT: usize = 64 * 1024 * 1024;
/// The Brick has buttons only: no pointer, no touch panel.
const INPUT_CLASSES: InputClasses = InputClasses::BUTTONS;
/// `TRIMUI Player1`, measured on the device: face buttons by position (Xbox
/// codes: 304 bottom, 305 right, 307 left, 308 top), so the right button
/// (printed A) is CIRCLE, the framework's confirm, as on rg-ds-plus. Select
/// and Start arrive as BTN_THUMBL/BTN_THUMBR (317/318), not 314/315. The
/// D-pad is a hat; L2/R2 are axes (BRICK_TRIGGERS).
const BRICK_KEYMAP: &[(u16, u32)] = &[
    (304, btn::CROSS),
    (305, btn::CIRCLE),
    (307, btn::SQUARE),
    (308, btn::TRIANGLE),
    (310, btn::LTRIGGER),
    (311, btn::RTRIGGER),
    (317, btn::SELECT),
    (318, btn::START),
];
/// L2/R2 arrive as ABS_Z/ABS_RZ, -32768 at rest and 32767 pressed: the second
/// shoulder pair, ZL/ZR.
const BRICK_TRIGGERS: &[(u16, u32)] = &[(2, btn::ZL), (5, btn::ZR)];
/// Menu (BTN_MODE, 316) and Vol-/Vol+ (114/115) map to these bits, outside
/// every `btn::*` value. The program consumes them; the guest never sees them.
const QUIT: u32 = 1 << 31;
const VOLUME: u32 = 1 << 30;
fn keymap_with_quit() -> Vec<(u16, u32)> {
    let mut keymap = BRICK_KEYMAP.to_vec();
    keymap.extend([(316, QUIT), (114, VOLUME), (115, VOLUME)]);
    keymap
}
/// Menu quits on release, unless a volume key went down while it was held:
/// NextUI's keymon runs in the background and uses Menu+Vol for brightness.
#[derive(Default)]
struct MenuQuit {
    held: bool,
    chord: bool,
}
impl MenuQuit {
    /// Strips the private bits from `frame`; true when Menu was released alone.
    fn update(&mut self, frame: &mut InputFrameBuilder) -> bool {
        let menu = frame.buttons & QUIT != 0;
        let volume = frame.buttons & VOLUME != 0;
        frame.buttons &= !(QUIT | VOLUME);
        let quit = self.held && !menu && !self.chord;
        self.chord = menu && (self.chord || volume);
        self.held = menu;
        quit
    }
}
static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}
/// An evdev device whose lone Menu press-and-release stops the main loop,
/// like SIGTERM.
#[cfg(target_os = "linux")]
struct MenuQuits(pocket_linux_evdev::Evdev, MenuQuit);
#[cfg(target_os = "linux")]
impl InputSource for MenuQuits {
    fn classes(&self) -> InputClasses {
        self.0.classes()
    }
    fn poll(&mut self, frame: &mut InputFrameBuilder) {
        self.0.poll(frame);
        if self.1.update(frame) {
            STOP.store(true, Ordering::Relaxed);
        }
    }
}
fn error(value: impl std::fmt::Debug) -> io::Error {
    io::Error::other(format!("{value:?}"))
}
#[derive(Default)]
struct Options {
    package: Option<PathBuf>,
    fb: Option<PathBuf>,
    inputs: Vec<PathBuf>,
    frames: Option<u64>,
    headless: bool,
    check: bool,
    cpu: bool,
    vsync: bool,
    /// Hosts the package's worker may fetch over HTTPS.
    hosts: Vec<String>,
}
fn parse_options(
    args: impl IntoIterator<Item = String>,
) -> Result<Option<Options>, Box<dyn Error>> {
    let mut output = Options::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--help" => {
                println!("pocket-trimui-brick [--package app.pkb] [--fb /dev/fb0] [--input /dev/input/eventN]... [--frames N] [--cpu] [--vsync] [--allow-host HOST]... [--check | --headless]\nHost contract {} is compiled in from the build's host export. Default bundle: /usr/share/pocketjs/app.pkb. Menu quits. Renders with GLES 2 in an SDL2 window; --cpu renders with the CPU on fbdev; --vsync asks SDL for swap interval 1. audio.pcm plays through SDL2 audio (not under --headless). A package's worker fetches over HTTPS from the --allow-host hosts only. --headless is an explicit diagnostic output.", profile::ID);
                return Ok(None);
            }
            "--headless" => output.headless = true,
            "--check" => output.check = true,
            "--cpu" => output.cpu = true,
            "--vsync" => output.vsync = true,
            "--package" | "--fb" | "--input" | "--frames" | "--allow-host" => {
                let value = args.next().ok_or_else(|| error("missing option value"))?;
                match arg.as_str() {
                    "--package" => output.package = Some(value.into()),
                    "--fb" => output.fb = Some(value.into()),
                    "--input" => output.inputs.push(value.into()),
                    "--allow-host" => output.hosts.push(value),
                    _ => output.frames = Some(value.parse()?),
                }
            }
            _ => return Err(error(format!("unknown option {arg}")).into()),
        }
    }
    Ok(Some(output))
}
/// Reject display and input facts these drivers cannot honor: one fixed
/// display and the evdev input classes. The host config rejects promised
/// services this program does not compose before the build.
fn supported(profile: Profile) -> Result<Profile, Box<dyn Error>> {
    if profile.dynamic_viewport.is_some()
        || profile.auxiliary.is_some()
        || !INPUT_CLASSES.contains(profile.required_inputs)
    {
        return Err(error("profile promises capabilities absent from this Linux program").into());
    }
    Ok(profile)
}
struct DiagnosticInput;
impl InputSource for DiagnosticInput {
    fn classes(&self) -> InputClasses {
        INPUT_CLASSES
    }
    fn poll(&mut self, _: &mut InputFrameBuilder) {}
}
/// The rquickjs guest with `globalThis.audio` mounted on every new context
/// when the program has an audio device, and the package's worker domain
/// (started after the UI realm, latched before each frame).
#[cfg(not(feature = "aot"))]
struct BrickGuest {
    inner: RquickjsGuest,
    /// Mounts `globalThis.audio` on a new context.
    audio: Option<MountAudio>,
    #[cfg(target_os = "linux")]
    worker: Option<pocket_linux_worker::WorkerDomain>,
}
#[cfg(not(feature = "aot"))]
type MountAudio = Box<dyn for<'js> Fn(&rquickjs::Ctx<'js>) -> rquickjs::Result<()>>;
#[cfg(not(feature = "aot"))]
fn worker_failed(message: String) -> RuntimeError {
    eprintln!("pocket-trimui-brick: worker: {message}");
    RuntimeError::Guest
}
#[cfg(not(feature = "aot"))]
impl Guest for BrickGuest {
    fn initialize(
        &mut self,
        ops: OpContext,
        environment: &GuestEnvironment<'_>,
    ) -> Result<(), RuntimeError> {
        #[cfg(target_os = "linux")]
        if let Some(worker) = &mut self.worker {
            worker.stop(&self.inner);
        }
        self.inner.initialize(ops, environment)?;
        if let Some(mount) = &self.audio {
            if !matches!(self.inner.with(|ctx| mount(&ctx)), Some(Ok(()))) {
                return Err(RuntimeError::Guest);
            }
        }
        #[cfg(target_os = "linux")]
        if let Some(worker) = &mut self.worker {
            worker
                .start(&self.inner, environment)
                .map_err(worker_failed)?;
        }
        Ok(())
    }
    fn evaluate(&mut self, code: &[u8]) -> Result<(), RuntimeError> {
        self.inner.evaluate(code)
    }
    fn evaluate_bytecode(&mut self, envelope: &[u8]) -> Result<(), RuntimeError> {
        self.inner.evaluate_bytecode(envelope)
    }
    fn frame(&mut self, frame: &GuestFrame<'_>) -> Result<(), RuntimeError> {
        #[cfg(target_os = "linux")]
        if let Some(worker) = &mut self.worker {
            worker.latch(&self.inner).map_err(worker_failed)?;
        }
        self.inner.frame(frame)
    }
    fn collect(&mut self) -> Result<(), RuntimeError> {
        self.inner.collect()
    }
    fn shutdown(&mut self) {
        #[cfg(target_os = "linux")]
        if let Some(worker) = &mut self.worker {
            worker.stop(&self.inner);
        }
        self.inner.shutdown()
    }
}
fn register<D: DisplayOutput + 'static>(
    runtime: &mut Runtime,
    display: D,
    size: [u32; 2],
    renderer: pocket_runtime::RendererId,
) -> Result<(), Box<dyn Error>> {
    let descriptor = display.descriptor();
    if [descriptor.width, descriptor.height] != size {
        return Err(error("display geometry does not match profile").into());
    }
    runtime.add_display(display, renderer).map_err(error)?;
    Ok(())
}
/// The package to boot, past the size guard; `--check` admits it, prints the
/// result and answers None.
#[cfg(not(feature = "aot"))]
fn open_package(
    package: Option<PathBuf>,
    check: bool,
    profile: &Profile,
) -> Result<Option<FileSource>, Box<dyn Error>> {
    let path = package.unwrap_or_else(|| "/usr/share/pocketjs/app.pkb".into());
    let mut source = FileSource::open(&path)?;
    if check {
        let package = LoadedPackage::load(
            &mut source,
            &profile.host_facts(profile::HOST_ABI, profile::PROFILE_HASH),
            PACKAGE_LIMIT,
        )
        .map_err(error)?;
        println!(
            "package admitted: {} ({}, {} Hz at {} Hz)",
            path.display(),
            profile.id,
            package.timing.tick_hz,
            package.timing.cadence_hz
        );
        return Ok(None);
    }
    // Guard resource allocation before the runtime copies the file.
    if pocket_drivers::PackageSource::length(&source).map_err(error)? > PACKAGE_LIMIT {
        return Err(error("package exceeds 64 MiB").into());
    }
    Ok(Some(source))
}
fn run(options: Options) -> Result<(), Box<dyn Error>> {
    let profile = supported(profile::profile().ok_or_else(|| error("missing exported profile"))?)?;
    let size = profile.viewport;
    let budget = (size[0] as usize)
        .checked_mul(size[1] as usize)
        .and_then(|n| n.checked_mul(8))
        .filter(|n| *n <= 256 * 1024 * 1024)
        .ok_or_else(|| error("framebuffer budget exceeds 256 MiB"))?;
    let mut runtime = Runtime::new(RuntimeConfig {
        profile_hash: profile::PROFILE_HASH,
        host_abi: profile::HOST_ABI,
        heap_limit: 32 * 1024 * 1024,
        frame_buffer_budget: budget,
        profile: profile.clone(),
    })
    .map_err(error)?;
    // A MicroTS build links its app: no package to open or check.
    #[cfg(not(feature = "aot"))]
    let Some(source) = open_package(options.package.clone(), options.check, &profile)?
    else {
        return Ok(());
    };
    let raster = |runtime: &mut Runtime| -> Result<_, Box<dyn Error>> {
        Ok(runtime
            .add_renderer(pocket_raster::RasterRenderer::new(profile.density).map_err(error)?)
            .map_err(error)?)
    };
    // The JavaScript guest's services: audio.pcm (the device opens with the
    // first stream) and the package's worker. A MicroTS build mounts neither.
    #[cfg(not(feature = "aot"))]
    let mut mount_audio: Option<MountAudio> = None;
    #[cfg(all(target_os = "linux", not(feature = "aot")))]
    let mut worker = None;
    if options.headless {
        let renderer = raster(&mut runtime)?;
        let geometry = pocket_linux_fbdev::Geometry {
            width: size[0],
            height: size[1],
            x_offset: 0,
            y_offset: 0,
            stride: size[0] as usize * 4,
            mapping_bytes: budget / 2,
            bits_per_pixel: 32,
            red: pocket_linux_fbdev::Channel {
                offset: 16,
                bits: 8,
            },
            green: pocket_linux_fbdev::Channel { offset: 8, bits: 8 },
            blue: pocket_linux_fbdev::Channel { offset: 0, bits: 8 },
            alpha: pocket_linux_fbdev::Channel {
                offset: 24,
                bits: 8,
            },
        };
        register(
            &mut runtime,
            pocket_linux_fbdev::Framebuffer::new(vec![0; budget / 2], geometry)?,
            size,
            renderer,
        )?;
        runtime
            .add_input_source(Box::new(DiagnosticInput))
            .map_err(error)?;
    } else {
        #[cfg(target_os = "linux")]
        {
            if options.cpu {
                let renderer = raster(&mut runtime)?;
                let display =
                    pocket_linux_fbdev::open(options.fb.unwrap_or_else(|| "/dev/fb0".into()))?;
                register(&mut runtime, display, size, renderer)?;
                eprintln!("display: fbdev (timer pacing)");
            } else {
                let (renderer, display) = sdl::open(size, options.vsync)?;
                let renderer = runtime.add_renderer(renderer).map_err(error)?;
                register(&mut runtime, display, size, renderer)?;
            }
            #[cfg(not(feature = "aot"))]
            {
                let state = std::rc::Rc::new(audio::Audio::new(Box::new(audio::open)));
                mount_audio = Some(Box::new(move |ctx: &rquickjs::Ctx<'_>| {
                    audio::mount(ctx, state.clone())
                }));
                worker = Some(pocket_linux_worker::WorkerDomain::new(Box::new(
                    net::Https::new(options.hosts.clone()),
                )));
            }
            let mut inputs = options.inputs;
            if inputs.is_empty() {
                if let Ok(entries) = std::fs::read_dir("/dev/input") {
                    inputs = entries
                        .filter_map(Result::ok)
                        .map(|entry| entry.path())
                        .filter(|path| {
                            path.file_name()
                                .is_some_and(|name| name.to_string_lossy().starts_with("event"))
                        })
                        .collect();
                    inputs.sort();
                }
            }
            if inputs.len() > 16 {
                return Err(error("at most 16 evdev sources are supported").into());
            }
            let keymap = keymap_with_quit();
            for (index, path) in inputs.iter().enumerate() {
                let mut device = pocket_linux_evdev::Evdev::open(
                    path,
                    profile.logical_viewports[0],
                    index as u32 * 16,
                    16,
                )?;
                device.set_keymap(&keymap);
                device.set_axis_buttons(BRICK_TRIGGERS);
                runtime
                    .add_input_source(Box::new(MenuQuits(device, MenuQuit::default())))
                    .map_err(error)?;
            }
        }
        #[cfg(not(target_os = "linux"))]
        return Err(error("fbdev requires Linux; use --headless for diagnostics").into());
    }
    #[cfg(not(feature = "aot"))]
    {
        runtime
            .set_package_source(Box::new(source))
            .map_err(error)?;
        runtime
            .set_guest(Box::new(BrickGuest {
                inner: RquickjsGuest::default(),
                audio: mount_audio,
                #[cfg(target_os = "linux")]
                worker,
            }))
            .map_err(error)?;
        runtime.boot().map_err(error)?;
    }
    #[cfg(feature = "aot")]
    {
        // ponytail: a compiled app gets neither audio nor a worker yet
        aot::boot(&mut runtime, profile.logical_viewports[0]).map_err(error)?;
    }
    unsafe {
        libc::signal(libc::SIGINT, stop as *const () as libc::sighandler_t);
        libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t);
    }
    let mut clock = MonotonicClock::default();
    // One frame per cadence period; each advances the package rate divided by
    // the cadence in core ticks.
    let cadence_hz = runtime
        .timing()
        .ok_or_else(|| error("the package did not boot"))?
        .cadence_hz;
    let mut schedule = TickSchedule::new(cadence_hz, clock.now(), 1).map_err(error)?;
    let mut frames = 0u64;
    while !STOP.load(Ordering::Relaxed) && options.frames.is_none_or(|limit| frames < limit) {
        schedule.wait_next(&mut clock).map_err(error)?;
        runtime.tick().map_err(error)?;
        frames += 1;
    }
    runtime.shutdown().map_err(error)?;
    println!(
        "completed {frames} logical ticks; {}x{}; {}",
        size[0], size[1], profile.id
    );
    Ok(())
}
fn main() {
    match parse_options(std::env::args().skip(1)).and_then(|options| match options {
        Some(options) => run(options),
        None => Ok(()),
    }) {
        Ok(()) => {}
        Err(error) => {
            eprintln!("pocket-trimui-brick: {error}");
            std::process::exit(1);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drivers_reject_display_and_input_facts_they_cannot_honor() {
        let exported = profile::profile().unwrap();
        assert!(supported(exported.clone()).is_ok());
        let mut dynamic = exported.clone();
        dynamic.dynamic_viewport = Some([[240, 180], [1920, 1080]]);
        let mut auxiliary = exported.clone();
        auxiliary.auxiliary = Some([320, 240]);
        auxiliary.auxiliary_logical = std::borrow::Cow::Borrowed(&[[320, 240]]);
        let mut text = exported;
        text.required_inputs |= InputClasses::TEXT;
        for profile in [dynamic, auxiliary, text] {
            assert!(supported(profile).is_err());
        }
    }
    use pocket_linux_evdev::AxisRange;
    use pocket_spec::btn;
    fn report(d: &mut pocket_linux_evdev::Decoder) -> InputFrameBuilder {
        d.event(0, 0, 0);
        let mut f = InputFrameBuilder::new();
        d.append(&mut f);
        f
    }
    fn brick() -> pocket_linux_evdev::Decoder {
        let mut d =
            pocket_linux_evdev::Decoder::new([512, 384], [AxisRange { min: 0, max: 1 }; 2], 0, 16)
                .unwrap();
        d.set_keymap(&keymap_with_quit());
        let range = AxisRange {
            min: -32768,
            max: 32767,
        };
        let triggers: Vec<_> = BRICK_TRIGGERS
            .iter()
            .map(|&(code, mask)| (code, mask, range))
            .collect();
        d.set_axis_buttons(&triggers);
        d
    }
    #[test]
    fn brick_l2_r2_axes_press_zl_and_zr() {
        let mut d = brick();
        d.event(3, 2, 32767);
        d.event(3, 5, 32767);
        assert_eq!(report(&mut d).buttons, btn::ZL | btn::ZR);
        d.event(3, 2, -32768);
        assert_eq!(report(&mut d).buttons, btn::ZR);
    }
    #[test]
    fn brick_select_start_and_face_buttons_map_by_position() {
        let mut d = brick();
        for code in [317, 318, 305, 304] {
            d.event(1, code, 1);
        }
        assert_eq!(
            report(&mut d).buttons,
            btn::SELECT | btn::START | btn::CIRCLE | btn::CROSS
        );
    }
    #[test]
    fn private_menu_and_volume_bits_never_reach_the_guest() {
        let mut d = brick();
        let mut m = MenuQuit::default();
        for code in [316, 114, 305] {
            d.event(1, code, 1);
        }
        let mut f = report(&mut d);
        assert!(!m.update(&mut f));
        assert_eq!(f.buttons, btn::CIRCLE);
    }
    #[test]
    fn menu_quits_on_release_not_on_press() {
        let mut d = brick();
        let mut m = MenuQuit::default();
        d.event(1, 316, 1);
        assert!(!m.update(&mut report(&mut d)));
        d.event(1, 316, 0);
        assert!(m.update(&mut report(&mut d)));
    }
    #[test]
    fn menu_with_volume_is_nextui_brightness_not_quit() {
        let mut d = brick();
        let mut m = MenuQuit::default();
        for (code, value) in [(316, 1), (115, 1), (115, 0), (316, 0)] {
            d.event(1, code, value);
            assert!(!m.update(&mut report(&mut d)));
        }
        // the chord is over: the next lone Menu tap quits again
        d.event(1, 316, 1);
        assert!(!m.update(&mut report(&mut d)));
        d.event(1, 316, 0);
        assert!(m.update(&mut report(&mut d)));
    }
    use pocket_drivers::{DisplayRole, PixelFormat, TargetOwnership};
    #[cfg(feature = "aot")]
    #[test]
    fn the_compiled_app_boots_and_ticks_headless() {
        let options = parse_options(["--headless", "--frames", "30"].map(String::from));
        run(options.unwrap().unwrap()).unwrap();
    }
    #[test]
    fn allow_host_options_collect_the_hosts() {
        let args = ["--allow-host", "a.example", "--allow-host", "b.example"];
        let o = parse_options(args.map(String::from)).unwrap().unwrap();
        assert_eq!(o.hosts, ["a.example", "b.example"]);
    }
    #[test]
    fn gpu_is_default_and_flags_select_cpu_or_vsync() {
        let o = parse_options(Vec::<String>::new()).unwrap().unwrap();
        assert!(!o.cpu && !o.vsync);
        let o = parse_options(["--cpu".to_string()]).unwrap().unwrap();
        assert!(o.cpu);
        let o = parse_options(["--vsync".to_string()]).unwrap().unwrap();
        assert!(o.vsync);
    }
    #[test]
    fn letterbox_centres_the_panel_in_the_window() {
        use pocket_gles::Viewport;
        assert_eq!(
            sdl::letterbox([1024, 768], [960, 544]),
            Viewport::new(32, 112, 960, 544)
        );
        assert_eq!(
            sdl::letterbox([1024, 768], [1024, 768]),
            Viewport::new(0, 0, 1024, 768)
        );
    }
    #[test]
    fn sdl_display_is_a_device_owned_rgba_primary_panel() {
        let d = sdl::descriptor([1024, 768]);
        assert_eq!((d.width, d.height, d.stride_bytes), (1024, 768, 4096));
        assert_eq!(d.format, PixelFormat::Rgba8888);
        assert_eq!(d.target_ownership, TargetOwnership::DeviceOwned);
        assert_eq!(d.role, DisplayRole::Primary);
        assert!(d.double_buffered);
    }
}
