//! The system font over the C ABI: the pack a program maps, the requests for
//! characters it lacks, and the reader of a larger pack for the task that
//! answers them.
use super::modify;
use crate::FontRequest;
use alloc::{boxed::Box, rc::Rc, vec::Vec};
use core::{ffi::c_void, ptr};
use pocket_drivers::abi::{
    PocketFontPack, PocketFontReadFn, PocketFontRequest, PocketFontRequestFn, PocketRuntime,
    POCKET_STATUS_FAILED, POCKET_STATUS_INVALID, POCKET_STATUS_OK,
};
use pocketjs_core::system_font::FontPackFile;

/// Bytes the caller of the C ABI keeps readable until destroy.
struct Lent(&'static [u8]);

impl AsRef<[u8]> for Lent {
    fn as_ref(&self) -> &[u8] {
        self.0
    }
}

/// # Safety
/// runtime is live; pack supplies length readable bytes until destroy.
pub unsafe fn pocket_runtime_set_system_font(
    runtime: *mut PocketRuntime,
    pack: *const u8,
    length: usize,
) -> i32 {
    if pack.is_null() {
        return POCKET_STATUS_INVALID;
    }
    let pack = Lent(unsafe { core::slice::from_raw_parts(pack, length) });
    unsafe { modify(runtime, |runtime| runtime.set_system_font(Rc::new(pack))) }
}

/// # Safety
/// runtime is live; callback and context stay valid until destroy.
pub unsafe fn pocket_runtime_set_font_request(
    runtime: *mut PocketRuntime,
    callback: Option<PocketFontRequestFn>,
    context: *mut c_void,
) -> i32 {
    unsafe {
        modify(runtime, |runtime| {
            runtime.set_font_request(callback.map(|callback| {
                Box::new(move |request: FontRequest| {
                    let request = PocketFontRequest {
                        struct_size: size_of::<PocketFontRequest>(),
                        codepoint: request.codepoint,
                        px: request.px as u32,
                        bold: request.bold as u32,
                    };
                    callback(context, &request);
                }) as crate::FontRequestFn
            }))
        })
    }
}

/// # Safety
/// request supplies its announced readable prefix.
unsafe fn read_request(request: *const PocketFontRequest) -> Option<FontRequest> {
    let request = unsafe { PocketFontRequest::read_prefix(request) }?;
    Some(FontRequest {
        codepoint: request.codepoint,
        px: u8::try_from(request.px).ok()?,
        bold: request.bold != 0,
    })
}

/// # Safety
/// runtime is live; request supplies its announced readable prefix and a
/// nonnull record length readable bytes.
pub unsafe fn pocket_runtime_answer_font_request(
    runtime: *mut PocketRuntime,
    request: *const PocketFontRequest,
    record: *const u8,
    length: usize,
) -> i32 {
    let Some(request) = (unsafe { read_request(request) }) else {
        return POCKET_STATUS_INVALID;
    };
    let record =
        (!record.is_null()).then(|| unsafe { core::slice::from_raw_parts(record, length) });
    unsafe {
        modify(runtime, |runtime| {
            runtime.answer_font_request(request, record)
        })
    }
}

struct File {
    pack: FontPackFile,
    read: PocketFontReadFn,
    context: *mut c_void,
    record: Vec<u8>,
}

fn reader(read: PocketFontReadFn, context: *mut c_void) -> impl FnMut(u32, &mut [u8]) -> bool {
    move |offset, bytes| {
        // SAFETY: open's caller keeps callback and context valid until close.
        let status = unsafe { read(context, offset, bytes.as_mut_ptr(), bytes.len()) };
        status == POCKET_STATUS_OK
    }
}

/// # Safety
/// callback and context stay valid until close.
pub unsafe fn pocket_font_pack_open(
    read: Option<PocketFontReadFn>,
    context: *mut c_void,
) -> *mut PocketFontPack {
    let Some(read) = read else {
        return ptr::null_mut();
    };
    FontPackFile::open(&mut reader(read, context)).map_or(ptr::null_mut(), |pack| {
        Box::into_raw(Box::new(File {
            pack,
            read,
            context,
            record: Vec::new(),
        }))
        .cast()
    })
}

/// # Safety
/// pack is an open handle used by one thread; request supplies its announced
/// readable prefix, out capacity writable bytes and length writable storage.
pub unsafe fn pocket_font_pack_read(
    pack: *mut PocketFontPack,
    request: *const PocketFontRequest,
    out: *mut u8,
    capacity: usize,
    length: *mut usize,
) -> i32 {
    let Some(file) = (unsafe { pack.cast::<File>().as_mut() }) else {
        return POCKET_STATUS_INVALID;
    };
    let Some(request) = (unsafe { read_request(request) }) else {
        return POCKET_STATUS_INVALID;
    };
    if out.is_null() || length.is_null() {
        return POCKET_STATUS_INVALID;
    }
    let mut read = reader(file.read, file.context);
    match file.pack.read_record(&mut read, request, &mut file.record) {
        Ok(true) if file.record.len() > capacity => POCKET_STATUS_INVALID,
        Ok(found) => {
            let bytes = if found { &file.record[..] } else { &[] };
            unsafe {
                ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len());
                length.write_unaligned(bytes.len());
            }
            POCKET_STATUS_OK
        }
        Err(()) => POCKET_STATUS_FAILED,
    }
}

/// # Safety
/// pack is null or an open handle, not used again.
pub unsafe fn pocket_font_pack_close(pack: *mut PocketFontPack) {
    if !pack.is_null() {
        drop(unsafe { Box::from_raw(pack.cast::<File>()) });
    }
}
