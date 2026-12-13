//! The GE consumes native triangles and indexed map tiles before PocketJS
//! encodes the instrument text. It borrows the same list and display buffers.
use core::ffi::c_void;
use pocketjs_psp::{frame, host, psp::sys};
use sys::{
    ClutPixelFormat, GuPrimitive, GuState, MipmapLevel, TextureColorComponent, TextureEffect,
    TextureFilter, TexturePixelFormat, VertexType,
};

#[repr(C)]
struct Texture {
    pixels: *const c_void,
    palette: *const c_void,
    width: i32,
    height: i32,
    format: u32,
    flags: u32,
}

const VERTEX: VertexType = VertexType::from_bits_truncate(
    VertexType::TEXTURE_32BITF.bits()
        | VertexType::COLOR_8888.bits()
        | VertexType::VERTEX_32BITF.bits()
        | VertexType::TRANSFORM_2D.bits(),
);

extern "C" {
    fn render_cruise();
}

pub unsafe fn underlay() {
    render_cruise();
    // The vertex pool and tile storage stay live and immutable until this
    // function runs again. The encoder reserves the rest of the list.
    let end = sys::sceGuGetMemory(0) as usize;
    if end.wrapping_sub(host::list_ptr() as usize) & 0x1fff_ffff >= 512 * 1024 {
        frame::halt("Shenzhen: GE command budget");
    }
}

#[no_mangle]
unsafe extern "C" fn ge_clip(x: i32, y: i32, right: i32, bottom: i32) {
    sys::sceGuScissor(x, y, right, bottom);
}

#[no_mangle]
unsafe extern "C" fn ge_publish(bytes: *const c_void, length: u32) {
    sys::sceKernelDcacheWritebackRange(bytes, length);
}

#[no_mangle]
unsafe extern "C" fn ge_submit(image: *const Texture, vertices: *const c_void, count: u32, sprites: bool) {
    let opaque = image.as_ref().is_some_and(|t| t.flags & 2 != 0);
    if opaque {
        sys::sceGuDisable(GuState::Blend);
    } else {
        sys::sceGuEnable(GuState::Blend);
    }
    if let Some(t) = image.as_ref() {
        sys::sceGuEnable(GuState::Texture2D);
        let format = match t.format {
            0 => TexturePixelFormat::Psm8888,
            1 => TexturePixelFormat::Psm5650,
            2 => {
                sys::sceGuClutMode(ClutPixelFormat::Psm8888, 0, 255, 0);
                sys::sceGuClutLoad(32, t.palette);
                TexturePixelFormat::PsmT8
            }
            _ => frame::halt("Shenzhen: texture format"),
        };
        sys::sceGuTexMode(format, 0, 0, 1);
        sys::sceGuTexImage(MipmapLevel::None, t.width, t.height, t.width, t.pixels);
        sys::sceGuTexFlush();
        let effect = if opaque { TextureEffect::Replace } else { TextureEffect::Modulate };
        sys::sceGuTexFunc(effect, TextureColorComponent::Rgba);
        let filter = || {
            if t.flags & 1 != 0 {
                TextureFilter::Linear
            } else {
                TextureFilter::Nearest
            }
        };
        sys::sceGuTexFilter(filter(), filter());
    } else {
        sys::sceGuDisable(GuState::Texture2D);
    }
    ge_publish(vertices, count * 24);
    sys::sceGuDrawArray(
        if sprites { GuPrimitive::Sprites } else { GuPrimitive::Triangles },
        VERTEX,
        count as i32,
        core::ptr::null(),
        vertices,
    );
}

#[no_mangle]
unsafe extern "C" fn cruise_fail(code: u32) -> ! {
    frame::halt(&alloc::format!("Shenzhen: scene error {code:04x}"))
}

#[no_mangle]
unsafe extern "C" fn inflate_tile(dst: *mut u8, size: usize, src: *const u8, bytes: usize) -> bool {
    let output = core::slice::from_raw_parts_mut(dst, size);
    let input = core::slice::from_raw_parts(src, bytes);
    miniz_oxide::inflate::decompress_slice_iter_to_slice(
        output,
        core::iter::once(input),
        true,
        false,
    ) == Ok(size)
}
