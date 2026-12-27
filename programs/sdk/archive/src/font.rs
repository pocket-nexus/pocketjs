//! The exported system font symbols over `pocket_runtime::abi`.
use core::ffi::c_void;
use pocket_drivers::abi::*;
use pocket_runtime::abi;

/// # Safety
/// runtime is live; pack supplies length readable bytes until destroy.
#[no_mangle]
pub unsafe extern "C" fn pocket_runtime_set_system_font(
    runtime: *mut PocketRuntime,
    pack: *const u8,
    length: usize,
) -> i32 {
    unsafe { abi::pocket_runtime_set_system_font(runtime, pack, length) }
}
/// # Safety
/// runtime is live; callback and context stay valid until destroy.
#[no_mangle]
pub unsafe extern "C" fn pocket_runtime_set_font_request(
    runtime: *mut PocketRuntime,
    callback: Option<PocketFontRequestFn>,
    context: *mut c_void,
) -> i32 {
    unsafe { abi::pocket_runtime_set_font_request(runtime, callback, context) }
}
/// # Safety
/// runtime is live; request supplies its announced readable prefix and a
/// nonnull record length readable bytes.
#[no_mangle]
pub unsafe extern "C" fn pocket_runtime_answer_font_request(
    runtime: *mut PocketRuntime,
    request: *const PocketFontRequest,
    record: *const u8,
    length: usize,
) -> i32 {
    unsafe { abi::pocket_runtime_answer_font_request(runtime, request, record, length) }
}
/// # Safety
/// callback and context stay valid until close.
#[no_mangle]
pub unsafe extern "C" fn pocket_font_pack_open(
    read: Option<PocketFontReadFn>,
    context: *mut c_void,
) -> *mut PocketFontPack {
    unsafe { abi::pocket_font_pack_open(read, context) }
}
/// # Safety
/// pack is an open handle used by one thread; request supplies its announced
/// readable prefix, out capacity writable bytes and length writable storage.
#[no_mangle]
pub unsafe extern "C" fn pocket_font_pack_read(
    pack: *mut PocketFontPack,
    request: *const PocketFontRequest,
    out: *mut u8,
    capacity: usize,
    length: *mut usize,
) -> i32 {
    unsafe { abi::pocket_font_pack_read(pack, request, out, capacity, length) }
}
/// # Safety
/// pack is null or an open handle, not used again.
#[no_mangle]
pub unsafe extern "C" fn pocket_font_pack_close(pack: *mut PocketFontPack) {
    unsafe { abi::pocket_font_pack_close(pack) }
}
