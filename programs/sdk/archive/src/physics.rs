//! The `physics` feature: every runtime `pocket_runtime_create` returns has
//! the `pocket-diorama` engine (which wraps `pocket-physics`) installed, so a
//! plan that requests `ui.physics` is admitted where the profile declares it.
//! Archives built without the feature do not link either crate; their
//! runtimes report ops 52..56 unsupported and reject such a plan at boot.
//!
//! The feature also exports the two native ports of the engine
//! (`pocket/physics.h`): `pocket_runtime_physics_input`, a sensor sample for
//! the engine, and `pocket_runtime_physics_feedback`, the haptic and tone
//! records its feedback rules queued. Neither crosses the guest.
use alloc::boxed::Box;
use alloc::vec::Vec;
use pocket_drivers::abi::{PocketRuntime, POCKET_STATUS_INVALID, POCKET_STATUS_OK};
use pocket_runtime::abi::{self, Handle};

/// Install the engine in a runtime `abi::pocket_runtime_create` returned.
/// A null runtime stays null; a failed install destroys it and returns null.
///
/// # Safety
/// `runtime` is null or a live runtime no other call is using.
pub(crate) unsafe fn install(runtime: *mut PocketRuntime) -> *mut PocketRuntime {
    let Some(handle) = (unsafe { Handle::from_raw(runtime) }) else {
        return runtime;
    };
    let installed = handle.with_runtime(|runtime| {
        runtime.set_physics(Box::new(pocket_diorama::Diorama::new()))
    });
    if installed.is_err() {
        unsafe { abi::pocket_runtime_destroy(runtime) };
        return core::ptr::null_mut();
    }
    runtime
}

/// `pocket_runtime_physics_input`: one sample of input `channel`
/// (`PHYSICS_INPUT`), `count` floats at `values`. Call between ticks.
///
/// # Safety
/// `runtime` is null or live; `values` holds `count` floats.
#[no_mangle]
pub unsafe extern "C" fn pocket_runtime_physics_input(runtime: *mut PocketRuntime, channel: u32, values: *const f32, count: usize) -> i32 {
    let Some(handle) = (unsafe { Handle::from_raw(runtime) }) else {
        return POCKET_STATUS_INVALID;
    };
    if values.is_null() || count == 0 || count > 16 {
        return POCKET_STATUS_INVALID;
    }
    let values = unsafe { core::slice::from_raw_parts(values, count) };
    match handle.op_context().core_mut() {
        Ok(mut state) => {
            state.ui.physics_input(channel, values);
            POCKET_STATUS_OK
        }
        Err(_) => POCKET_STATUS_INVALID,
    }
}

/// `pocket_runtime_physics_feedback`: move up to `capacity` floats of queued
/// feedback records (`DIORAMA_FEEDBACK_WORDS` each) into `out` and return how
/// many were written; records past the capacity are dropped. Call between
/// ticks.
///
/// # Safety
/// `runtime` is null or live; `out` has room for `capacity` floats.
#[no_mangle]
pub unsafe extern "C" fn pocket_runtime_physics_feedback(runtime: *mut PocketRuntime, out: *mut f32, capacity: usize) -> usize {
    let Some(handle) = (unsafe { Handle::from_raw(runtime) }) else {
        return 0;
    };
    if out.is_null() {
        return 0;
    }
    let mut records: Vec<f32> = Vec::new();
    match handle.op_context().core_mut() {
        Ok(mut state) => state.ui.physics_take_feedback(&mut records),
        Err(_) => return 0,
    }
    let words = pocketjs_core::spec::diorama::FEEDBACK_WORDS;
    let n = records.len().min(capacity / words * words);
    unsafe { core::ptr::copy_nonoverlapping(records.as_ptr(), out, n) };
    n
}
