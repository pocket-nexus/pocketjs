//! Little-endian ARMv7-A NEON. The host enables and preserves SIMD state.
//! Keep AAPCS32, block sizes and measured crossover points in this module.

mod kernels;
mod nearest;
pub(crate) use nearest::Nearest;
#[cfg(pocket_simd_linear)]
pub(crate) mod linear;

const LANES: usize = 8;
pub(super) const MIN_MODULATE: usize = 2 * LANES;

#[inline]
pub(super) fn fill(pixels: &mut [[u8; 4]], color: [u8; 4]) -> usize {
    let blocks = pixels.len() / LANES;
    if blocks == 0 {
        return 0;
    }
    // SAFETY: NEON is enabled and each complete block reads and writes
    // exactly 32 bytes of the exclusively borrowed destination, byte aligned.
    unsafe {
        kernels::fill(
            pixels.as_mut_ptr().cast(),
            blocks,
            u32::from_le_bytes(color),
        )
    };
    blocks * LANES
}

#[inline]
pub(super) fn blend<const ARGB: bool>(pixels: &mut [[u8; 4]], colors: &[[u8; 4]]) -> usize {
    let len = colors.len().min(pixels.len());
    let blocks = len / LANES;
    if blocks == 0 {
        return 0;
    }
    let kernel = if ARGB {
        kernels::blend_argb
    } else {
        kernels::blend_rgba
    };
    // SAFETY: NEON is enabled, both slices cover every complete block and
    // cannot overlap. Only the destination is written, with byte alignment.
    unsafe { kernel(pixels.as_mut_ptr().cast(), colors.as_ptr().cast(), blocks) };
    blocks * LANES
}

#[inline]
pub(super) fn modulate(colors: &mut [u32], src: Option<&[u8]>, [r, g, b, a]: [u32; 4]) -> usize {
    if colors.len() < MIN_MODULATE {
        return 0;
    }
    let blocks = colors.len() / LANES;
    let dst = colors.as_mut_ptr();
    let src = match src {
        Some(bytes) => bytes[..blocks * LANES * 4].as_ptr(),
        None => dst.cast_const().cast(),
    };
    // SAFETY: Both ranges cover every 32-byte block. They are disjoint or
    // identical, and each byte-aligned load precedes its matching store.
    unsafe {
        if r == 255 && g == 255 && b == 255 {
            kernels::alpha(dst, blocks, a, src);
        } else {
            let tint = u32::from_le_bytes([r as u8, g as u8, b as u8, a as u8]);
            kernels::modulate(dst, blocks, tint, src);
        }
    }
    blocks * LANES
}

#[inline]
pub(super) fn coverage(dst: &mut [[u8; 4]], src: &[u8], color: [u8; 4]) -> usize {
    let blocks = dst.len().min(src.len()) / LANES;
    if blocks == 0 {
        return 0;
    }
    let kernel = if color[3] == 255 {
        kernels::coverage_opaque
    } else {
        kernels::coverage
    };
    // SAFETY: Each block reads eight coverage bytes and accesses exactly
    // eight disjoint destination pixels. All accesses are byte aligned.
    unsafe {
        kernel(
            dst.as_mut_ptr().cast(),
            src.as_ptr(),
            blocks,
            u32::from_le_bytes(color),
        )
    };
    blocks * LANES
}

#[inline]
pub(super) fn expand_565(dst: &mut [u8], src: &[u8], swap: bool) -> usize {
    let blocks = (src.len() / 2).min(dst.len() / 4) / LANES;
    if blocks == 0 {
        return 0;
    }
    // SAFETY: Each block reads 16 bytes and writes 32, with byte alignment.
    unsafe { kernels::expand_565(dst.as_mut_ptr(), src.as_ptr(), blocks, swap) };
    blocks * LANES
}

#[inline]
pub(crate) fn can_fill_565(row_pixels: usize) -> bool {
    row_pixels >= LANES
}

// Two full blocks amortize row setup even with a scalar tail. A single
// block can still accelerate a short row when no shared LUT is selected.
#[inline]
pub(crate) fn prefer_fill_565(row_pixels: usize) -> bool {
    row_pixels >= 2 * LANES
}

#[inline]
pub(super) fn fill_565(dst: &mut [u8], color: [u8; 4]) -> usize {
    let blocks = dst.len() / (2 * LANES);
    if blocks == 0 {
        return 0;
    }
    // SAFETY: Each block reads and writes 16 bytes inside the exclusively
    // borrowed little-endian destination. No alignment beyond u8 is required.
    unsafe { kernels::fill_565(dst.as_mut_ptr(), blocks, u32::from_le_bytes(color)) };
    blocks * LANES
}

#[inline]
pub(super) fn blend_565(dst: &mut [u8], src: &[[u8; 4]]) -> usize {
    let len = (dst.len() / 2).min(src.len());
    let blocks = len / LANES;
    if blocks == 0 {
        return 0;
    }
    // SAFETY: Each block reads 32 source bytes and accesses 16 disjoint
    // little-endian RGB565 destination bytes, with byte alignment.
    unsafe { kernels::blend_565(dst.as_mut_ptr(), src.as_ptr().cast(), blocks) };
    blocks * LANES
}

// Each pair of products holds four 64-bit numerators. Unzip their
// high halves, then shift all channels by the same negative exponent.
#[inline]
pub(super) fn gouraud(
    out: &mut [u32],
    num: &mut [u32; 4],
    step: &[u32; 4],
    magic: u32,
    shift: u32,
) {
    if !out.is_empty() {
        // SAFETY: `out` has space for one packed pixel per iteration.
        unsafe {
            write_gouraud::<false>(out.as_mut_ptr().cast(), out.len(), num, step, magic, shift);
        }
    }
}

// `dst` must be writable for `len` nonzero packed pixels and disjoint from
// `num` and `step`. The NEON lane store accepts byte-aligned destinations.
#[inline]
unsafe fn write_gouraud<const ARGB: bool>(
    dst: *mut u8,
    len: usize,
    num: &mut [u32; 4],
    step: &[u32; 4],
    magic: u32,
    shift: u32,
) {
    unsafe {
        core::arch::asm!(
            "vld1.32 {{q0}}, [{num}]",
            "vld1.32 {{q1}}, [{step}]",
            "vdup.32 d16, {magic}",
            "vdup.32 q9, {shift}",
            ".if {argb}",
            "vdup.32 d25, {order}",
            ".endif",
            "2:",
            "vmull.u32 q2, d0, d16",
            "vmull.u32 q3, d1, d16",
            "vadd.i32 q0, q0, q1",
            "vuzp.32 q2, q3",
            "vshl.u32 q10, q3, q9",
            "vmovn.i32 d22, q10",
            "vmovn.i16 d24, q11",
            ".if {argb}",
            "vtbl.8 d24, {{d24}}, d25",
            ".endif",
            "subs {n}, {n}, #1",
            "vst1.32 {{d24[0]}}, [{dst}]!",
            "bne 2b",
            "vst1.32 {{q0}}, [{num}]",
            num = in(reg) num.as_mut_ptr(),
            step = in(reg) step.as_ptr(),
            magic = in(reg) magic,
            shift = in(reg) shift.wrapping_neg(),
            argb = const ARGB as u8,
            order = in(reg) if ARGB { u32::from_le_bytes([2, 1, 0, 3]) } else { 0 },
            n = inout(reg) len => _,
            dst = inout(reg) dst => _,
            out("q0") _,
            out("q1") _,
            out("q2") _,
            out("q3") _,
            out("q8") _,
            out("q9") _,
            out("q10") _,
            out("q11") _,
            out("q12") _,
            options(nostack)
        );
    }
}

#[inline]
pub(super) fn gouraud_blend<const ARGB: bool>(
    dst: &mut [[u8; 4]],
    num: &mut [u32; 4],
    step: &[u32; 4],
    magic: u32,
    shift: u32,
    const_alpha: u32,
) -> usize {
    let len = dst.len();
    if const_alpha == 255 && len != 0 && len < 3 * LANES {
        // Short opaque spans fit the single-pixel loop without the block setup
        // or an intermediate color buffer. The interpolated alpha is 255.
        // SAFETY: `dst` has `len` packed pixels and holds no input arrays.
        unsafe { write_gouraud::<ARGB>(dst.as_mut_ptr().cast(), len, num, step, magic, shift) };
        return len;
    }

    let blocks = len / LANES;
    if blocks == 0 {
        return 0;
    }
    let kernel = if ARGB {
        kernels::gouraud_blend_argb
    } else {
        kernels::gouraud_blend_rgba
    };
    // SAFETY: Each block reads and writes exactly 32 bytes inside `dst` with
    // byte alignment; `num` and `step` remain valid and disjoint from `dst`.
    unsafe {
        kernel(
            dst.as_mut_ptr().cast(),
            blocks,
            num,
            step,
            magic,
            shift.wrapping_neg(),
            const_alpha,
        );
    }
    blocks * LANES
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kernels_leave_the_partial_block_to_the_caller() {
        let mut pixels = [[1, 2, 3, 4]; 33];
        let mut colors = [0x80402010; 33];
        let done = pixels.len() / LANES * LANES;
        assert_eq!(fill(&mut pixels, [6, 5, 4, 127]), done);
        let src = [0x80402010u32.to_le_bytes(); 33];
        assert_eq!(blend::<false>(&mut pixels, &src), done);
        assert_eq!(modulate(&mut colors, None, [1, 2, 3, 4]), done);
        let cov = [0x80u8; 33];
        assert_eq!(coverage(&mut pixels, &cov, [6, 5, 4, 255]), done);
        assert_eq!(coverage(&mut pixels, &cov, [6, 5, 4, 127]), done);
        let src16 = [0x5au8; 66];
        let mut dst565 = [0x3cu8; 66];
        assert_eq!(expand_565(pixels.as_flattened_mut(), &src16, false), done);
        assert_eq!(blend_565(&mut dst565, &src), done);
        assert_eq!(fill_565(&mut dst565, [6, 5, 4, 127]), done);
        assert_eq!(dst565[done * 2], 0x3c);
        assert_eq!(dst565[done * 2 + 1], 0x3c);
        assert_eq!(pixels[done], [1, 2, 3, 4]);
        assert_eq!(colors[done], 0x80402010);
    }
}
