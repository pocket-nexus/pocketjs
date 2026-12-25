//! Optional row kernels. The rasterizer's portable operations handle short
//! spans, partial blocks and targets without a matching backend.

#[cfg(pocket_simd_backend = "armv7a_neon")]
mod armv7a_neon;
#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn coverage_prefix(dst: &mut [u8], src: &[u8], color: [u8; 4]) -> usize {
    backend::coverage(dst.as_chunks_mut::<4>().0, src, color)
}

#[cfg(test)]
mod tests;
#[cfg(all(test, any(pocket_simd_fill, pocket_simd_blend, pocket_simd_modulate)))]
mod timing;

#[cfg(pocket_simd_backend = "armv7a_neon")]
use armv7a_neon as backend;
#[cfg(pocket_simd_blend)]
pub(super) use backend::{can_fill_565, prefer_fill_565, Nearest};

#[cfg(pocket_simd_linear)]
pub(super) use backend::linear;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct LinearColumn {
    pub x0: u16,
    pub x1: u16,
    pub fx: u16,
}
#[cfg(pocket_simd_modulate)]
pub(super) const MIN_MODULATE: usize = backend::MIN_MODULATE;

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn expand_565<'d, 's>(
    dst: &'d mut [u8],
    src: &'s [u8],
    swap: bool,
) -> (&'d mut [u8], &'s [u8]) {
    let done = backend::expand_565(dst, src, swap);
    (&mut dst[4 * done..], &src[2 * done..])
}

#[cfg(pocket_simd_blend)]
#[inline]
fn rgb565_bytes(dst: &mut [u16]) -> &mut [u8] {
    const { assert!(cfg!(target_endian = "little")) };
    // SAFETY: The byte view covers the same exclusive slice with weaker alignment.
    unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast(), dst.len() * 2) }
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn fill_565(dst: &mut [u16], color: [u8; 4]) -> usize {
    backend::fill_565(rgb565_bytes(dst), color)
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn fill_565_bytes(dst: &mut [u8], color: [u8; 4]) -> usize {
    backend::fill_565(dst, color)
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn blend_565(dst: &mut [u16], src: &[[u8; 4]]) -> usize {
    backend::blend_565(rgb565_bytes(dst), src)
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn blend_565_bytes(dst: &mut [u8], src: &[[u8; 4]]) -> usize {
    backend::blend_565(dst, src)
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn gouraud(
    out: &mut [u32],
    num: &mut [u32; 4],
    step: &[u32; 4],
    magic: u32,
    shift: u32,
) {
    backend::gouraud(out, num, step, magic, shift)
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn gouraud_blend<const ARGB: bool>(
    dst: &mut [u8],
    num: &mut [u32; 4],
    step: &[u32; 4],
    magic: u32,
    shift: u32,
    const_alpha: u32,
) -> usize {
    backend::gouraud_blend::<ARGB>(
        dst.as_chunks_mut::<4>().0,
        num,
        step,
        magic,
        shift,
        const_alpha,
    )
}

#[cfg(pocket_simd_fill)]
#[inline]
pub(super) fn fill_prefix(dst: &mut [u8], color: [u8; 4]) -> usize {
    backend::fill(dst.as_chunks_mut::<4>().0, color)
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn rgba_bytes(colors: &[u32]) -> &[[u8; 4]] {
    // SAFETY: DrawList words have RGBA byte order on little-endian targets.
    // [u8; 4] has the same size as u32, weaker alignment and no invalid bits.
    const { assert!(cfg!(target_endian = "little")) };
    unsafe { core::slice::from_raw_parts(colors.as_ptr().cast(), colors.len()) }
}

#[cfg(pocket_simd_blend)]
#[inline]
pub(super) fn blend_prefix<const ARGB: bool>(dst: &mut [u8], src: &[[u8; 4]]) -> usize {
    backend::blend::<ARGB>(dst.as_chunks_mut::<4>().0, src)
}

#[cfg(pocket_simd_modulate)]
#[inline]
pub(super) fn modulate_prefix(colors: &mut [u32], src: Option<&[u8]>, tint: [u32; 4]) -> usize {
    backend::modulate(colors, src, tint)
}
