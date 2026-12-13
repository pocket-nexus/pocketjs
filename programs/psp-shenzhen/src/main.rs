#![no_std]
#![no_main]

extern crate alloc;
mod ge;
#[cfg(feature = "verify")]
mod verify;

use core::ffi::CStr;
use pocketjs_psp::{
    frame::{self, Program},
    host,
    libquickjs_sys::*,
    psp::sys,
    service_bindings::{add_fn, arg_i32},
};

pocketjs_psp::module!("Shenzhen", run);

extern "C" {
    fn init_cruise();
    fn cruise_step(us: u32, command: u32, output: *mut u32);
    fn cruise_name(index: u32) -> *const core::ffi::c_char;
    fn JS_NewStringLen(ctx: *mut JSContext, value: *const u8, length: usize) -> JSValue;
}

// Only the guest worker calls these functions. There is one embedded guest.
static mut LAST_UPDATE: u64 = 0;
static mut LAST_POWER_TICK: u64 = 0;

unsafe extern "C" fn step(
    ctx: *mut JSContext,
    _this: JSValue,
    argc: i32,
    argv: *mut JSValue,
) -> JSValue {
    if argc != 2 {
        return JS_UNDEFINED;
    }
    let command = arg_i32(ctx, argc, argv, 0) as u32;
    let mut bytes = 0;
    let dst = JS_GetArrayBuffer(ctx, &mut bytes, *argv.add(1));
    if dst.is_null() {
        JS_FreeValue(ctx, JS_GetException(ctx));
        return JS_UNDEFINED;
    }
    if bytes != 16 * 4 || !dst.cast::<u32>().is_aligned() {
        return JS_UNDEFINED;
    }
    let now = host::now_us();
    let elapsed = now.saturating_sub(LAST_UPDATE);
    let delta = if LAST_UPDATE == 0 || elapsed > 250_000 {
        0
    } else {
        elapsed as u32
    };
    LAST_UPDATE = now;
    cruise_step(delta, command, dst.cast());
    // A paused simulation permits normal display timeout and suspend.
    if command & 64 == 0 && now.saturating_sub(LAST_POWER_TICK) > 5_000_000 {
        sys::scePowerTick(sys::PowerTick::All);
        LAST_POWER_TICK = now;
    }
    JS_UNDEFINED
}

unsafe extern "C" fn name(
    ctx: *mut JSContext,
    _this: JSValue,
    argc: i32,
    argv: *mut JSValue,
) -> JSValue {
    let id = arg_i32(ctx, argc, argv, 0) as u32;
    let s = CStr::from_ptr(cruise_name(id)).to_bytes();
    JS_NewStringLen(ctx, s.as_ptr(), s.len())
}

struct Cruise {
    #[cfg(feature = "verify")]
    verify: verify::Verify,
}
impl Program for Cruise {
    type Exit = core::convert::Infallible;

    #[cfg(feature = "verify")]
    fn buttons(&mut self, raw: u32) -> u32 {
        self.verify.buttons(raw)
    }

    #[cfg(feature = "verify")]
    unsafe fn end_frame(&mut self, runtime: &mut pocketjs_psp::Runtime) -> Option<Self::Exit> {
        self.verify.record(runtime);
        None
    }

    unsafe fn globals(&mut self, ctx: *mut JSContext, global: JSValue) {
        add_fn(ctx, global, b"shenzhenStep\0", step, 2);
        add_fn(ctx, global, b"shenzhenName\0", name, 1);
    }

    unsafe fn underlay(&self) -> Option<unsafe fn()> {
        Some(ge::underlay)
    }
}

fn run() {
    unsafe {
        init_cruise();
        sys::sceKernelDcacheWritebackAll();
        let options = pocketjs_psp::Options {
            devtools: false,
            cadence: Some(60),
            ..Default::default()
        };
        let mut cruise = Cruise {
            #[cfg(feature = "verify")]
            verify: verify::Verify::new(),
        };
        match pocketjs_psp::embedded::source()
            .and_then(|source| frame::run(source, options, &mut cruise))
        {
            Ok(never) => match never {},
            Err(error) => frame::halt(&error),
        }
    }
}
