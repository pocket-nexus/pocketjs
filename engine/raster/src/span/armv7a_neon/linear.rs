//! RGBA8 linear interpolation for quads and textured triangles.

use super::super::LinearColumn;
use crate::{lerp_texels, Scratch, TexTriangle, SPAN};

#[repr(C)]
struct TriLinearTap {
    off0: u32,
    fx: u16,
    fy: u16,
}

#[repr(C)]
struct TriLinearParams {
    u: [f32; 3],
    inv_area: f32,
    v: [f32; 3],
    tw_256: f32,
    th_256: f32,
    width: i32,
    tw_max: i32,
    th_max: i32,
    w_start: [i32; 3],
    step: [i32; 3],
}

// The assembly consumes two 6-byte columns, or two 8-byte taps, at a time.
const _: () = {
    assert!(core::mem::size_of::<LinearColumn>() == 6);
    assert!(core::mem::size_of::<TriLinearTap>() == 8);
    assert!(core::mem::offset_of!(TriLinearParams, w_start) == 48);
};

pub(crate) const MIN_QUAD: usize = super::LANES;

/// Rows and columns must index the validated RGBA8 texture. For interior
/// spans, every x1 must be x0 + 1. A zero fy selects horizontal sampling.
/// The assembly loop requires at least one complete pair.
#[inline]
pub(crate) unsafe fn quad<'a>(
    pixels: &[u8],
    row0: usize,
    row1: usize,
    columns: &[LinearColumn],
    fy: u32,
    colors: &'a mut Scratch<u32>,
    interior: bool,
) -> &'a mut [u32] {
    let count = columns.len();
    debug_assert!(count >= MIN_QUAD);
    let slots = &mut colors.0[..count];
    let src = pixels.as_ptr();
    let cols = columns.as_ptr();
    let dst = slots.as_mut_ptr().cast::<u32>();
    // SAFETY: The caller supplies clamped coordinates. Both slices cover count.
    let done = unsafe {
        if fy == 0 {
            if interior {
                linear_horiz_rgba8::<true>(src, row0, cols, count, dst)
            } else {
                linear_horiz_rgba8::<false>(src, row0, cols, count, dst)
            }
        } else if interior {
            linear_rgba8::<true>(src, row0, row1, cols, count, fy, dst)
        } else {
            linear_rgba8::<false>(src, row0, row1, cols, count, fy, dst)
        }
    };
    if done < count {
        let col = columns[done];
        let texels = pixels.as_chunks::<4>().0;
        let mix = |row: usize| {
            lerp_texels(
                u32::from_le_bytes(texels[row + col.x0 as usize]),
                u32::from_le_bytes(texels[row + col.x1 as usize]),
                u32::from(col.fx),
            )
        };
        let top = mix(row0);
        slots[done].write(if fy == 0 {
            top
        } else {
            lerp_texels(top, mix(row1), fy)
        });
    }
    // SAFETY: The kernel wrote every complete pair and the scalar path wrote
    // the odd final texel, so all `count` slots are initialized.
    unsafe { core::slice::from_raw_parts_mut(slots.as_mut_ptr().cast(), count) }
}

/// The texture must contain width * height RGBA8 texels for this triangle.
#[inline]
pub(crate) unsafe fn triangle(
    pixels: &[u8],
    tri: &TexTriangle,
    w_start: [i32; 3],
    step: [i32; 3],
    colors: &mut [u32],
) -> usize {
    let count = colors.len().min(SPAN) / 4 * 4;
    if count == 0 {
        return 0;
    }
    let params = TriLinearParams {
        u: tri.u,
        inv_area: tri.inv_area,
        v: tri.v,
        tw_256: tri.width as f32 * 256.0,
        th_256: tri.height as f32 * 256.0,
        width: tri.width as i32,
        tw_max: tri.width as i32 - 1,
        th_max: tri.height as i32 - 1,
        w_start,
        step,
    };
    let mut storage = core::mem::MaybeUninit::<[TriLinearTap; SPAN]>::uninit();
    let ptr = storage.as_mut_ptr().cast::<TriLinearTap>();
    // SAFETY: Each iteration writes two 16-byte vectors, initializing four
    // complete taps. Only expose the written prefix, a multiple of four <= SPAN.
    let interior = unsafe { tri_linear_coords(&params, ptr, count) };
    let taps = unsafe { core::slice::from_raw_parts(ptr, count) };
    let drow = tri.width as usize * 4;
    let src = pixels.as_ptr();
    let mut i = 0;
    while i < count {
        // A pair needs clamped loads if either tap touches the last column or row.
        let edge = |j: usize| (taps[j].off0 | taps[j + 1].off0) & 3 != 0;
        let clamped = !interior && edge(i);
        let mut end = count;
        if !interior {
            end = i + 2;
            while end < count && edge(end) == clamped {
                end += 2;
            }
        }
        let run = taps[i..end].as_ptr();
        let dst = colors[i..end].as_mut_ptr();
        // SAFETY: The coordinate kernel bounds each offset to this texture.
        // Each run contains complete pairs and uses the matching edge policy.
        unsafe {
            if clamped {
                gather::<true>(src, drow, run, end - i, dst);
            } else {
                gather::<false>(src, drow, run, end - i, dst);
            }
        }
        i = end;
    }
    count
}

const ALPHA_LANES: [u8; 8] = [3, 3, 3, 3, 7, 7, 7, 7];
const LANE_IDX: [i32; 4] = [0, 1, 2, 3];

#[inline]
unsafe fn linear_rgba8<const INTERIOR: bool>(
    pixels: *const u8,
    row0: usize,
    row1: usize,
    columns: *const LinearColumn,
    count: usize,
    fy: u32,
    colors: *mut u32,
) -> usize {
    let pairs = count / 2;
    let r0 = unsafe { pixels.add(row0 * 4) };
    let r1 = unsafe { pixels.add(row1 * 4) };
    let drow = (r1 as usize).wrapping_sub(r0 as usize);
    // SAFETY: Caller guarantees clamped column coordinates within the texture
    // and valid `count` entries in `columns` and `colors`. `vld1.32` without an
    // alignment qualifier uses byte alignment. `q0-q3` and `q8-q15` are
    // caller-saved AAPCS32 NEON registers.
    unsafe {
        core::arch::asm!(
            "vld1.8 {{d20}}, [{t1}]",
            "vdup.16 q14, {t2}",
            "rsb {t2}, {t2}, #256",
            "vdup.16 q15, {t2}",
            "2:",
            ".if {interior}",
            "ldrh {t1}, [{cols}, #0]",
            "ldrh {t2}, [{cols}, #6]",
            "add {t1}, {r0}, {t1}, lsl #2",
            "vld1.8 {{d0}}, [{t1}]",
            "add {t1}, {t1}, {drow}",
            "vld1.8 {{d2}}, [{t1}]",
            "add {t2}, {r0}, {t2}, lsl #2",
            "vld1.8 {{d1}}, [{t2}]",
            "add {t2}, {t2}, {drow}",
            "vld1.8 {{d3}}, [{t2}]",
            "vtrn.32 d0, d1",
            "vtrn.32 d2, d3",
            ".else",
            "ldrh {t1}, [{cols}, #0]",
            "ldrh {t2}, [{cols}, #6]",
            "add {t1}, {r0}, {t1}, lsl #2",
            "vld1.32 {{d0[0]}}, [{t1}]",
            "add {t1}, {t1}, {drow}",
            "vld1.32 {{d2[0]}}, [{t1}]",
            "add {t2}, {r0}, {t2}, lsl #2",
            "vld1.32 {{d0[1]}}, [{t2}]",
            "add {t2}, {t2}, {drow}",
            "vld1.32 {{d2[1]}}, [{t2}]",
            "ldrh {t1}, [{cols}, #2]",
            "ldrh {t2}, [{cols}, #8]",
            "add {t1}, {r0}, {t1}, lsl #2",
            "vld1.32 {{d1[0]}}, [{t1}]",
            "add {t1}, {t1}, {drow}",
            "vld1.32 {{d3[0]}}, [{t1}]",
            "add {t2}, {r0}, {t2}, lsl #2",
            "vld1.32 {{d1[1]}}, [{t2}]",
            "add {t2}, {t2}, {drow}",
            "vld1.32 {{d3[1]}}, [{t2}]",
            ".endif",
            "ldrh {t1}, [{cols}, #4]",
            "ldrh {t2}, [{cols}, #10]",
            "add {cols}, {cols}, #12",
            "vmovl.u8 q2, d0",
            "vmovl.u8 q3, d1",
            "vdup.16 d24, {t1}",
            "vdup.16 d25, {t2}",
            "rsb {t1}, {t1}, #256",
            "rsb {t2}, {t2}, #256",
            "vdup.16 d26, {t1}",
            "vdup.16 d27, {t2}",
            "vmul.i16 q2, q2, q13",
            "vmla.i16 q2, q3, q12",
            "vmovl.u8 q8, d2",
            "vmovl.u8 q9, d3",
            "vshrn.i16 d4, q2, #8",
            "vmul.i16 q8, q8, q13",
            "vmla.i16 q8, q9, q12",
            "vshrn.i16 d5, q8, #8",
            "vorr d0, d0, d1",
            "vorr d2, d2, d3",
            "vorr d0, d0, d2",
            // Widen d5 before q2 overwrites (d4, d5).
            "vmovl.u8 q3, d5",
            "vmovl.u8 q2, d4",
            "vtbl.8 d0, {{d0}}, d20",
            "vmul.i16 q2, q2, q15",
            "vmla.i16 q2, q3, q14",
            "vceq.i8 d0, d0, #0",
            "vshrn.i16 d4, q2, #8",
            "vbic d4, d4, d0",
            "subs {pairs}, {pairs}, #1",
            "vst1.32 {{d4}}, [{dst}]!",
            "bne 2b",
            interior = const INTERIOR as u8,
            r0 = in(reg) r0,
            drow = in(reg) drow,
            cols = inout(reg) columns => _,
            dst = inout(reg) colors => _,
            pairs = inout(reg) pairs => _,
            t1 = inout(reg) ALPHA_LANES.as_ptr() => _,
            t2 = inout(reg) fy => _,
            out("q0") _,
            out("q1") _,
            out("q2") _,
            out("q3") _,
            out("q8") _,
            out("q9") _,
            out("d20") _,
            out("q12") _,
            out("q13") _,
            out("q14") _,
            out("q15") _,
            options(nostack)
        );
    }
    pairs * 2
}

#[inline]
unsafe fn linear_horiz_rgba8<const INTERIOR: bool>(
    pixels: *const u8,
    row0: usize,
    columns: *const LinearColumn,
    count: usize,
    colors: *mut u32,
) -> usize {
    let pairs = count / 2;
    let r0 = unsafe { pixels.add(row0 * 4) };
    // SAFETY: Same preconditions and caller-saved register contract as `linear_rgba8`.
    unsafe {
        core::arch::asm!(
            "vld1.8 {{d20}}, [{t1}]",
            "2:",
            ".if {interior}",
            "ldrh {t1}, [{cols}, #0]",
            "ldrh {t2}, [{cols}, #6]",
            "add {t1}, {r0}, {t1}, lsl #2",
            "vld1.8 {{d0}}, [{t1}]",
            "add {t2}, {r0}, {t2}, lsl #2",
            "vld1.8 {{d1}}, [{t2}]",
            "vtrn.32 d0, d1",
            ".else",
            "ldrh {t1}, [{cols}, #0]",
            "ldrh {t2}, [{cols}, #6]",
            "add {t1}, {r0}, {t1}, lsl #2",
            "vld1.32 {{d0[0]}}, [{t1}]",
            "add {t2}, {r0}, {t2}, lsl #2",
            "vld1.32 {{d0[1]}}, [{t2}]",
            "ldrh {t1}, [{cols}, #2]",
            "ldrh {t2}, [{cols}, #8]",
            "add {t1}, {r0}, {t1}, lsl #2",
            "vld1.32 {{d1[0]}}, [{t1}]",
            "add {t2}, {r0}, {t2}, lsl #2",
            "vld1.32 {{d1[1]}}, [{t2}]",
            ".endif",
            "ldrh {t1}, [{cols}, #4]",
            "ldrh {t2}, [{cols}, #10]",
            "add {cols}, {cols}, #12",
            "vmovl.u8 q2, d0",
            "vmovl.u8 q3, d1",
            "vdup.16 d24, {t1}",
            "vdup.16 d25, {t2}",
            "rsb {t1}, {t1}, #256",
            "rsb {t2}, {t2}, #256",
            "vdup.16 d26, {t1}",
            "vdup.16 d27, {t2}",
            "vorr d0, d0, d1",
            "vmul.i16 q2, q2, q13",
            "vtbl.8 d0, {{d0}}, d20",
            "vmla.i16 q2, q3, q12",
            "vceq.i8 d0, d0, #0",
            "vshrn.i16 d4, q2, #8",
            "vbic d4, d4, d0",
            "subs {pairs}, {pairs}, #1",
            "vst1.32 {{d4}}, [{dst}]!",
            "bne 2b",
            interior = const INTERIOR as u8,
            r0 = in(reg) r0,
            cols = inout(reg) columns => _,
            dst = inout(reg) colors => _,
            pairs = inout(reg) pairs => _,
            t1 = inout(reg) ALPHA_LANES.as_ptr() => _,
            t2 = out(reg) _,
            out("q0") _,
            out("q2") _,
            out("q3") _,
            out("d20") _,
            out("q12") _,
            out("q13") _,
            options(nostack)
        );
    }
    pairs * 2
}

/// Compute 4-pixel batched affine bilinear sample taps for an
/// RGBA8 `TEX_TRI` span. Returns whether all taps are interior.
/// When `all_interior` is true, every tap satisfies `x0 < width - 1` and
/// `y0 < height - 1`, so `x1 == x0 + 1` and `y1 == y0 + 1`.
#[inline]
unsafe fn tri_linear_coords(
    params: &TriLinearParams,
    out: *mut TriLinearTap,
    count: usize,
) -> bool {
    let blocks = count / 4;
    let oob: u32;
    // SAFETY: The caller provides complete four-tap blocks. Clamp x and y
    // before computing byte offsets. Preserve d8-d15 across the operation.
    unsafe {
        core::arch::asm!(
            "vpush {{d8-d15}}",
            "vld1.32 {{d0-d3}}, [{params}]",
            "vld1.32 {{q13}}, [{t1}]",
            "add {t1}, {params}, #48",
            "vld1.32 {{d4[]}}, [{t1}]!",
            "vmov d5, d4",
            "vld1.32 {{d6[]}}, [{t1}]!",
            "vmov d7, d6",
            "vld1.32 {{d28[]}}, [{t1}]!",
            "vmov d29, d28",
            "vld1.32 {{d8[]}}, [{t1}]!",
            "vmov d9, d8",
            "vmla.i32 q2, q4, q13",
            "vshl.i32 q4, q4, #2",
            "vld1.32 {{d10[]}}, [{t1}]!",
            "vmov d11, d10",
            "vmla.i32 q3, q5, q13",
            "vshl.i32 q5, q5, #2",
            "vld1.32 {{d12[]}}, [{t1}]",
            "vmov d13, d12",
            "vmla.i32 q14, q6, q13",
            "vshl.i32 q6, q6, #2",
            "add {t1}, {params}, #32",
            "vld1.32 {{d14-d15}}, [{t1}]",
            "vdup.32 q13, d14[1]",
            "vmov.i32 q15, #0",
            "2:",
            "vcvt.f32.s32 q8, q2",
            "vcvt.f32.s32 q9, q3",
            "vcvt.f32.s32 q10, q14",
            "vadd.i32 q2, q2, q4",
            "vadd.i32 q3, q3, q5",
            "vadd.i32 q14, q14, q6",
            "vmul.f32 q8, q8, d1[1]",
            "vmul.f32 q9, q9, d1[1]",
            "vmul.f32 q10, q10, d1[1]",
            "vmul.f32 q11, q8, d0[0]",
            "vmul.f32 q12, q8, d2[0]",
            "vmla.f32 q11, q9, d0[1]",
            "vmla.f32 q12, q9, d2[1]",
            "vmla.f32 q11, q10, d1[0]",
            "vmla.f32 q12, q10, d3[0]",
            "vmul.f32 q11, q11, d3[1]",
            "vmul.f32 q12, q12, d14[0]",
            "vcvt.s32.f32 q11, q11",
            "vcvt.s32.f32 q12, q12",
            "vmov.i32 q9, #128",
            "vsub.i32 q11, q11, q9",
            "vsub.i32 q12, q12, q9",
            "vmov.i32 q9, #255",
            "vand q8, q11, q9",
            "vand q9, q12, q9",
            "vsli.32 q8, q9, #16",
            "vshr.s32 q11, q11, #8",
            "vshr.s32 q12, q12, #8",
            "vmov.i32 q10, #0",
            "vmax.s32 q11, q11, q10",
            "vmax.s32 q12, q12, q10",
            "vdup.32 q9, d15[0]",
            "vdup.32 q10, d15[1]",
            "vmin.s32 q11, q11, q9",
            "vmin.s32 q12, q12, q10",
            "vceq.i32 q9, q11, q9",
            "vceq.i32 q10, q12, q10",
            "vorr q15, q15, q9",
            "vorr q15, q15, q10",
            "vmla.i32 q11, q12, q13",
            "vshl.i32 q11, q11, #2",
            "vshr.u32 q9, q9, #31",
            "vshr.u32 q10, q10, #31",
            "vshl.i32 q10, q10, #1",
            "vorr q9, q9, q10",
            "vorr q11, q11, q9",
            "vzip.32 q11, q8",
            "vst1.32 {{d22-d23}}, [{out}]!",
            "vst1.32 {{d16-d17}}, [{out}]!",
            "subs {blocks}, {blocks}, #1",
            "bne 2b",
            "vorr d30, d30, d31",
            "vmov {t1}, {oob}, d30",
            "orr {oob}, {oob}, {t1}",
            "vpop {{d8-d15}}",
            params = in(reg) params,
            out = inout(reg) out => _,
            blocks = inout(reg) blocks => _,
            t1 = inout(reg) LANE_IDX.as_ptr() => _,
            oob = out(reg) oob,
            out("q0") _,
            out("q1") _,
            out("q2") _,
            out("q3") _,
            out("q8") _,
            out("q9") _,
            out("q10") _,
            out("q11") _,
            out("q12") _,
            out("q13") _,
            out("q14") _,
            out("q15") _,
        );
    }
    oob == 0
}

// Each call processes at least one complete pair. In clamped runs, the low
// bits of off0 indicate a repeated column (bit 0) or row (bit 1).
#[inline]
unsafe fn gather<const CLAMP: bool>(
    pixels: *const u8,
    drow: usize,
    taps: *const TriLinearTap,
    count: usize,
    colors: *mut u32,
) {
    let pairs = count / 2;
    // SAFETY: Caller guarantees `off0 & !3` points to a valid pixel in
    // `pixels`, bit 0 is set iff `x0 == width - 1`, and bit 1 is set iff
    // `y0 == height - 1`. Only caller-saved AAPCS32 NEON registers are used.
    unsafe {
        core::arch::asm!(
            "vld1.8 {{d20}}, [{t1}]",
            "2:",
            ".if {clamp}",
            "ldr {t1}, [{taps}, #0]",
            "tst {t1}, #3",
            "bne 4f",
            "add {t1}, {pixels}, {t1}",
            "vld1.8 {{d0}}, [{t1}]",
            "add {t1}, {t1}, {drow}",
            "vld1.8 {{d2}}, [{t1}]",
            "b 5f",
            "4:",
            "mov {t2}, {t1}",
            "bic {t1}, {t1}, #3",
            "add {t1}, {pixels}, {t1}",
            "vld1.32 {{d0[0]}}, [{t1}]",
            "tst {t2}, #1",
            "vld1.32 {{d0[1]}}, [{t1}]",
            "bne 41f",
            "add {t1}, {t1}, #4",
            "vld1.32 {{d0[1]}}, [{t1}]",
            "sub {t1}, {t1}, #4",
            "41:",
            "tst {t2}, #2",
            "beq 42f",
            "vmov d2, d0",
            "b 5f",
            "42:",
            "add {t1}, {t1}, {drow}",
            "vld1.32 {{d2[0]}}, [{t1}]",
            "tst {t2}, #1",
            "vld1.32 {{d2[1]}}, [{t1}]",
            "bne 5f",
            "add {t1}, {t1}, #4",
            "vld1.32 {{d2[1]}}, [{t1}]",
            "5:",
            "ldr {t1}, [{taps}, #8]",
            "tst {t1}, #3",
            "bne 6f",
            "add {t1}, {pixels}, {t1}",
            "vld1.8 {{d1}}, [{t1}]",
            "add {t1}, {t1}, {drow}",
            "vld1.8 {{d3}}, [{t1}]",
            "b 7f",
            "6:",
            "mov {t2}, {t1}",
            "bic {t1}, {t1}, #3",
            "add {t1}, {pixels}, {t1}",
            "vld1.32 {{d1[0]}}, [{t1}]",
            "tst {t2}, #1",
            "vld1.32 {{d1[1]}}, [{t1}]",
            "bne 61f",
            "add {t1}, {t1}, #4",
            "vld1.32 {{d1[1]}}, [{t1}]",
            "sub {t1}, {t1}, #4",
            "61:",
            "tst {t2}, #2",
            "beq 62f",
            "vmov d3, d1",
            "b 7f",
            "62:",
            "add {t1}, {t1}, {drow}",
            "vld1.32 {{d3[0]}}, [{t1}]",
            "tst {t2}, #1",
            "vld1.32 {{d3[1]}}, [{t1}]",
            "bne 7f",
            "add {t1}, {t1}, #4",
            "vld1.32 {{d3[1]}}, [{t1}]",
            "7:",
            ".else",
            "ldr {t1}, [{taps}, #0]",
            "ldr {t2}, [{taps}, #8]",
            "add {t1}, {pixels}, {t1}",
            "add {t2}, {pixels}, {t2}",
            "vld1.8 {{d0}}, [{t1}]",
            "add {t1}, {t1}, {drow}",
            "vld1.8 {{d2}}, [{t1}]",
            "vld1.8 {{d1}}, [{t2}]",
            "add {t2}, {t2}, {drow}",
            "vld1.8 {{d3}}, [{t2}]",
            ".endif",
            "add {t1}, {taps}, #4",
            "vld1.16 {{d24[]}}, [{t1}]!",
            "vld1.16 {{d28[]}}, [{t1}]",
            "add {t1}, {t1}, #6",
            "vld1.16 {{d25[]}}, [{t1}]!",
            "vld1.16 {{d29[]}}, [{t1}]",
            "add {taps}, {taps}, #16",
            "vtrn.32 d0, d1",
            "vtrn.32 d2, d3",
            // a*256 + (b-a)*f fits u16. The low half of the multiply-add
            // is exact even for negative differences. Truncate after each axis.
            "vsubl.u8 q2, d1, d0",
            "vsubl.u8 q8, d3, d2",
            "vshll.u8 q3, d0, #8",
            "vshll.u8 q9, d2, #8",
            "vmla.i16 q3, q2, q12",
            "vmla.i16 q9, q8, q12",
            "vorr d0, d0, d1",
            "vorr d2, d2, d3",
            "vshrn.i16 d4, q3, #8",
            "vshrn.i16 d5, q9, #8",
            "vorr d0, d0, d2",
            "vsubl.u8 q3, d5, d4",
            "vshll.u8 q8, d4, #8",
            "vtbl.8 d0, {{d0}}, d20",
            "vmla.i16 q8, q3, q14",
            "vceq.i8 d0, d0, #0",
            "vshrn.i16 d4, q8, #8",
            "vbic d4, d4, d0",
            "subs {pairs}, {pairs}, #1",
            "vst1.32 {{d4}}, [{dst}]!",
            "bne 2b",
            clamp = const CLAMP as u8,
            pixels = in(reg) pixels,
            drow = in(reg) drow,
            taps = inout(reg) taps => _,
            dst = inout(reg) colors => _,
            pairs = inout(reg) pairs => _,
            t1 = inout(reg) ALPHA_LANES.as_ptr() => _,
            t2 = out(reg) _,
            out("q0") _,
            out("q1") _,
            out("q2") _,
            out("q3") _,
            out("q8") _,
            out("q9") _,
            out("d20") _,
            out("q12") _,
            out("q14") _,
            options(nostack)
        );
    }
}
