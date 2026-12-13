//! PSP-specific boot, time, power management and the QuickJS service adapter.
//! Only the PocketJS worker enters these synchronous callbacks.
use crate::{
    assets::packs,
    scene::{Scene, Stats},
};
use alloc::{boxed::Box, vec::Vec};
use pocket_cruise::{Overlay, Session};
use pocketjs_psp::{
    frame::{self, Program},
    host,
    libquickjs_sys::*,
    psp::sys,
    service_bindings::add_fn,
};

pub fn graphics() -> host::GfxConfig {
    use pocket3d_title::{Layout, Surface};
    unsafe {
        let vram = sys::sceGeEdramGetAddr();
        let uncached = (vram as usize | 0x4000_0000) as *mut u8;
        sys::sceDisplaySetMode(sys::DisplayMode::Lcd, 480, 272);
        let mut surface = Surface {
            pixels: core::slice::from_raw_parts_mut(uncached, 512 * 272 * 4),
            width: 480,
            height: 272,
            stride: 512,
            layout: Layout::Rgba8,
        };
        pocket3d_title::play(&mut surface, |_| {
            sys::sceDisplaySetFrameBuf(
                vram,
                512,
                sys::DisplayPixelFormat::Psm8888,
                sys::DisplaySetBufSync::NextFrame,
            );
            sys::sceDisplayWaitVblankStart();
        });
    }
    host::GfxConfig { depth: true }
}

struct Engine {
    session: Session<'static>,
    overlay: Overlay,
    scene: Scene,
    stats: Stats,
}
// The single worker owns a single engine for the lifetime of the module.
// No callback holds this borrow while invoking JS code or another callback.
static mut ENGINE: *mut Engine = core::ptr::null_mut();
unsafe fn engine() -> &'static mut Engine {
    &mut *ENGINE
}
extern "C" {
    fn JS_NewStringLen(ctx: *mut JSContext, bytes: *const u8, n: usize) -> JSValue;
}
unsafe extern "C" fn receive(
    ctx: *mut JSContext,
    _this: JSValue,
    _argc: i32,
    _argv: *mut JSValue,
) -> JSValue {
    let state = engine();
    if let Some(line) = state.overlay.poll(&state.session.frame()) {
        JS_NewStringLen(ctx, line.as_ptr(), line.len())
    } else {
        JS_UNDEFINED
    }
}

unsafe fn read(ctx: *mut JSContext, argc: i32, args: *mut JSValue, open: bool) -> JSValue {
    if argc != 1 {
        return JS_UNDEFINED;
    }
    let mut n = 0;
    let p = JS_ToCStringLen2(ctx, &mut n, *args, 0);
    if p.is_null() {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return JS_UNDEFINED;
    }
    let bytes = core::slice::from_raw_parts(p.cast(), n);
    let state = engine();
    let result = if open {
        JS_NewBool(ctx, state.overlay.open(bytes))
    } else {
        state.overlay.send(&mut state.session, bytes);
        JS_UNDEFINED
    };
    JS_FreeCString(ctx, p);
    result
}
unsafe extern "C" fn open(
    ctx: *mut JSContext,
    _this: JSValue,
    argc: i32,
    args: *mut JSValue,
) -> JSValue {
    read(ctx, argc, args, true)
}
unsafe extern "C" fn send(
    ctx: *mut JSContext,
    _this: JSValue,
    argc: i32,
    args: *mut JSValue,
) -> JSValue {
    read(ctx, argc, args, false)
}
unsafe fn underlay() {
    let state = engine();
    state.stats = state.scene.draw(&state.session.frame());
}
struct Cruise {
    last: u64,
    power: u64,
    #[cfg(feature = "verify")]
    verify: crate::verify::Verify,
}

impl Program for Cruise {
    type Exit = core::convert::Infallible;
    fn buttons(&mut self, raw: u32) -> u32 {
        let now = host::now_us();
        let delta = now.saturating_sub(self.last);
        self.last = now;
        unsafe {
            let session = &mut engine().session;
            // Leave the route anchored across a system suspend or USB load.
            if delta <= 250_000 {
                session.advance(delta as u32);
            }
            if session.playing() && now.saturating_sub(self.power) >= 5_000_000 {
                sys::scePowerTick(sys::PowerTick::All);
                self.power = now;
            }
        }
        #[cfg(feature = "verify")]
        let raw = self.verify.buttons(raw);
        raw
    }
    #[cfg(feature = "verify")]
    unsafe fn end_frame(&mut self, runtime: &mut pocketjs_psp::Runtime) -> Option<Self::Exit> {
        let state = engine();
        self.verify
            .record(runtime, &state.session.frame(), state.stats);
        None
    }
    unsafe fn globals(&mut self, ctx: *mut JSContext, global: JSValue) {
        let ui = JS_GetPropertyStr(ctx, global, b"ui\0".as_ptr().cast());
        if JS_IsUndefined(ui) || JS_IsException(ui) {
            frame::halt("Cruise: no UI host");
        }
        add_fn(ctx, ui, b"svcOpen\0", open, 1);
        add_fn(ctx, ui, b"svcPoll\0", receive, 0);
        add_fn(ctx, ui, b"svcSend\0", send, 1);
        JS_FreeValue(ctx, ui);
    }
    unsafe fn underlay(&self) -> Option<unsafe fn()> {
        Some(underlay)
    }
}
pub fn run() {
    unsafe {
        let cities = packs().iter().map(|p| p.open()).collect::<Vec<_>>();
        ENGINE = Box::into_raw(Box::new(Engine {
            session: Session::new(Box::leak(cities.into_boxed_slice())),
            overlay: Overlay::default(),
            scene: Scene::new(),
            stats: Stats::default(),
        }));
        sys::sceKernelDcacheWritebackAll();
        let options = pocketjs_psp::Options {
            devtools: false,
            cadence: Some(60),
            ..Default::default()
        };
        let mut cruise = Cruise {
            last: 0,
            power: 0,
            #[cfg(feature = "verify")]
            verify: crate::verify::Verify::new(),
        };
        match pocketjs_psp::embedded::source()
            .and_then(|source| frame::run(source, options, &mut cruise))
        {
            Ok(never) => match never {},
            Err(err) => frame::halt(&err),
        }
    }
}
