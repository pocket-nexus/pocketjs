//! AAPCS32 leaf functions. Rust supplies the target's symbol spelling, ARM or
//! Thumb mode and object format. The fused Gouraud kernels save and restore
//! r4-r7 and d8-d13. Nearest sampling saves r4-r5. Other kernels use only
//! caller-saved registers.
//!
//! Callers supply a positive block count and eight pixels per block. Loads
//! and stores use byte alignment, including on a clipped framebuffer row.

use core::arch::naked_asm;

// d4/d5 hold low/high bytes. Replicate the high bits of each field to
// expand to eight bits. d0/d1/d2 are B/G/R for RGB565; d6 is 0xf8.
macro_rules! unpack_565 {
    () => {
        "
        vshr.u8  d1, d4, #5
        vshl.i8  d0, d4, #3
        vand     d2, d5, d6
        vsli.8   d1, d5, #3
        vsri.8   d0, d0, #5
        vsri.8   d2, d2, #5
        vshl.i8  d1, d1, #2
        vsri.8   d1, d1, #6"
    };
}

// Pack R/G/B in d0/d1/d2 into the low/high bytes in d4/d5.
macro_rules! pack_565 {
    () => {
        "
        vshr.u8   d4, d2, #3
        vshr.u8   d5, d1, #5
        vshr.u8   d1, d1, #2
        vsli.8    d4, d1, #5
        vand      d0, d0, d6
        vorr      d5, d5, d0"
    };
}

// r0 = destination, r1 = little-endian source, r2 = blocks, r3 = swap low/high fields.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn expand_565(
    dst: *mut u8,
    src: *const u8,
    blocks: usize,
    swap: bool,
) {
    naked_asm!(
        "
        vmov.i8  d6, #0xf8
        vmov.i8  d3, #255
    2:
        vld2.8   {d4-d5}, [r1]!
        cmp      r3, #0",
        unpack_565!(),
        "
        beq      3f
        vswp     d0, d2
    3:
        vst4.8   {d0-d3}, [r0]!
        subs     r2, r2, #1
        bne      2b
        bx       lr",
        options(raw)
    );
}

// For x <= 255*255, t = x + 128 and t + (t >> 8) both fit u16.
// (t + (t >> 8)) >> 8 equals (x + 127) / 255, including both endpoints.
macro_rules! narrow_rgb {
    () => {
        "
        vsra.u16  q11, q11, #8
        vsra.u16  q12, q12, #8
        vsra.u16  q13, q13, #8
        vshrn.i16 d0, q11, #8
        vshrn.i16 d1, q12, #8
        vshrn.i16 d2, q13, #8"
    };
}

// r0 = dst, r1 = blocks, r2 = source in destination byte order.
// Keep source * alpha + 128 and 255 - alpha live across the row.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn fill(dst: *mut u8, blocks: usize, color: u32) {
    naked_asm!(
        "
        vdup.32   d0, r2
        vdup.8    d1, d0[3]
        vmvn      d5, d1
        vbic.i32  d5, #0xff000000
        vorr.i32  d0, #0xff000000
        vorr.i32  d1, #0xff000000
        vmov.i16  q15, #128
        vmull.u8  q8, d0, d1
        vadd.i16  q8, q8, q15
    2:
        vld1.8    {d0-d3}, [r0]
        vmull.u8  q11, d0, d5
        vmull.u8  q12, d1, d5
        vmull.u8  q13, d2, d5
        vmull.u8  q14, d3, d5
        vadd.i16  q11, q11, q8
        vadd.i16  q12, q12, q8
        vadd.i16  q13, q13, q8
        vadd.i16  q14, q14, q8
        vsra.u16  q14, q14, #8",
        narrow_rgb!(),
        "
        vshrn.i16 d3, q14, #8
        vst1.8    {d0-d3}, [r0]!
        subs      r1, r1, #1
        bne       2b
        bx        lr",
        options(raw)
    );
}

// ARMv7 has no masked vector store. A binary mask needs no destination
// load, even if only some of its lanes are opaque.
macro_rules! store_lane {
    ($lane:literal) => {
        concat!(
            "tst r3, #(1 << (4 * ",
            $lane,
            "))\nbeq 9f\n",
            "add ip, r0, #(4 * ",
            $lane,
            ")\n",
            "vst4.8 {d0[",
            $lane,
            "], d1[",
            $lane,
            "], d2[",
            $lane,
            "], d3[",
            $lane,
            "]}, [ip]\n9:"
        )
    };
}

// d0-d3 are in destination channel order, d4 marks transparent lanes.
// Preserve their destination alpha and set every other alpha to 255.
macro_rules! blend_mixed {
    () => {
        concat!(
            "
                vld4.8    {d16-d19}, [r0]
                vmvn      d5, d3
                vmull.u8  q11, d0, d3
                vmull.u8  q12, d1, d3
                vmull.u8  q13, d2, d3
                vmlal.u8  q11, d16, d5
                vmlal.u8  q12, d17, d5
                vmlal.u8  q13, d18, d5
                vorn      d3, d19, d4
                vadd.i16  q11, q11, q15
                vadd.i16  q12, q12, q15
                vadd.i16  q13, q13, q15",
            narrow_rgb!()
        )
    };
}

// Two four-pixel windows produce one block. Each repr(C) Window is a
// byte offset followed by 16 lookup indices. Keep the samples in registers
// through the channel shuffle, alpha classification and blend.
macro_rules! nearest {
    ($name:ident, $reorder:literal) => {
        #[unsafe(naked)]
        pub(super) unsafe extern "C" fn $name(
            dst: *mut u8,
            src: *const u8,
            windows: *const u8,
            blocks: usize,
        ) {
            naked_asm!(
                "
                push      {r4, r5}
                vmov.i16  q15, #128
            2:
                ldr       ip, [r2], #4
                add       ip, r1, ip
                vld1.8    {d4-d5}, [r2]!
                vld1.8    {d16-d19}, [ip]
                ldr       ip, [r2], #4
                add       ip, r1, ip
                vld1.8    {d6-d7}, [r2]!
                vld1.8    {d20-d23}, [ip]
                vtbl.8    d0, {d16-d19}, d4
                vtbl.8    d1, {d16-d19}, d5
                vtbl.8    d2, {d20-d23}, d6
                vtbl.8    d3, {d20-d23}, d7
                vuzp.8    d0, d1
                vuzp.8    d2, d3
                vuzp.8    d1, d3
                vuzp.8    d0, d2
                vmov      r4, r5, d3
                and       ip, r4, r5
                cmn       ip, #1",
                $reorder,
                "
                beq       3f
                orrs      ip, r4, r5
                beq       4f
                // Only mixed blocks need destination reads. Hint at most
                // the next two complete blocks within this band.
                cmp       r3, #2
                blo       9f
                pld       [r0, #32]
                beq       9f
                pld       [r0, #64]
            9:
                vceq.i8   d4, d3, #0",
                blend_mixed!(),
                "
            3:
                vst4.8    {d0-d3}, [r0]
            4:
                add       r0, r0, #32
                subs      r3, r3, #1
                bne       2b
                pop       {r4, r5}
                bx        lr",
                options(raw)
            );
        }
    };
}

nearest!(nearest_rgba, "");
nearest!(nearest_argb, "vswp d0, d2");

// r0 = dst, r1 = packed RGBA source, r2 = remaining blocks including this one.
macro_rules! blend {
    ($name:ident, $reorder:literal) => {
        #[unsafe(naked)]
        pub(super) unsafe extern "C" fn $name(dst: *mut u8, src: *const u8, blocks: usize) {
            naked_asm!(
                "
                vmov.i8   d7, #255
                vmov.i16  q15, #128
            2:
                // Prefetch four blocks ahead only within this span.
                cmp       r2, #5
                blo       9f
                pld       [r1, #128]
            9:
                vld4.8    {d0-d3}, [r1]!
            3:
                vceq.i8   d5, d3, d7
                // Pack transparent and opaque lanes into two nibble masks.
                vceq.i8   d4, d3, #0
                vshrn.i16 d6, q2, #4
                vmov      r3, ip, d6
                mvns      r3, r3
                beq       5f",
                $reorder,
                "
                // If every active lane is opaque, skip the destination load.
                cmp       r3, ip
                beq       6f
                // Issue a destination hint only when this block needs a read.
                cmp       r2, #16
                blo       9f
                pld       [r0, #128]
            9:
                // One active nibble shifts to f0000000, regardless of lane.
                clz       ip, r3
                lsl       r3, r3, ip
                cmp       r3, #0xf0000000
                beq       7f",
                blend_mixed!(),
                "
            4:
                vst4.8    {d0-d3}, [r0]
            5:
                add       r0, r0, #32
                subs      r2, r2, #1
                bne       2b
                bx        lr
            6:
                cmn       r3, #1
                bne       12f
            14:
                vst4.8    {d0-d3}, [r0]!
                subs      r2, r2, #1
                beq       13f
                cmp       r2, #5
                blo       15f
                pld       [r1, #128]
            15:
                vld4.8    {d0-d3}, [r1]!
                vmov      r3, ip, d3
                and       r3, r3, ip
                cmn       r3, #1
                // Classify the first non-opaque block without reloading it.
                bne       3b",
                $reorder,
                "
                b         14b
            13:
                bx        lr
            12:",
                store_lane!(0),
                store_lane!(1),
                store_lane!(2),
                store_lane!(3),
                store_lane!(4),
                store_lane!(5),
                store_lane!(6),
                store_lane!(7),
                "
                b         5b
            7:
                // Four bits per lane make 28 - clz the byte offset.
                // Gather the four channels at lane + [0, 8, 16, 24].
                rsb       ip, ip, #28
                add       r3, r0, ip
                vld1.32   {d6[]}, [r3]
                lsr       ip, ip, #2
                vdup.8    d4, ip
                movw      ip, #0x0800
                movt      ip, #0x1810
                vdup.32   d5, ip
                vtbl.8    d16, {d3}, d4
                vadd.i8   d4, d4, d5
                vmvn      d17, d16
                vtbl.8    d4, {d0-d3}, d4
                vmull.u8  q11, d6, d17
                vmlal.u8  q11, d4, d16
                vrshr.u16 q8, q11, #8
                vraddhn.u16 d0, q11, q8
                vorr.i32  d0, #0xff000000
                vst1.32   {d0[0]}, [r3]
                b         5b",
                options(raw)
            );
        }
    };
}

blend!(blend_rgba, "");
blend!(blend_argb, "vswp d0, d2");

// r0 = little-endian RGB565 destination, r1 = blocks, r2 = packed RGBA.
// Broadcast source * alpha + 128 once per row. The destination channels
// arrive in B/G/R order, so accumulate d2 into red and d0 into blue.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn fill_565(dst: *mut u8, blocks: usize, color: u32) {
    naked_asm!(
        "
        vdup.32   d4, r2
        vdup.8    d3, d4[3]
        vmov.i16  q15, #128
        vmull.u8  q14, d4, d3
        vmvn      d7, d3
        vmov.i8   d6, #0xf8
        vadd.i16  q14, q14, q15
        vdup.16   q8, d28[0]
        vdup.16   q9, d28[1]
        vdup.16   q10, d28[2]
    2:
        vld2.8    {d4-d5}, [r0]
        vmov      q11, q8
        vmov      q12, q9
        vmov      q13, q10",
        unpack_565!(),
        "
        vmlal.u8  q11, d2, d7
        vmlal.u8  q13, d0, d7
        vmlal.u8  q12, d1, d7",
        narrow_rgb!(),
        pack_565!(),
        "
        subs      r1, r1, #1
        vst2.8    {d4-d5}, [r0]!
        bne       2b
        bx        lr",
        options(raw)
    );
}

// r0 = little-endian RGB565 destination, r1 = packed RGBA source, r2 = blocks.
// All loads and stores use byte alignment.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn blend_565(dst: *mut u8, src: *const u8, blocks: usize) {
    naked_asm!(
        "
        vmov.i8   d6, #0xf8
        vmov.i16  q15, #128
    2:
        vld4.8    {d0-d3}, [r1]!
        vmov      r3, ip, d3
        cmp       r3, #0
        bne       3f
        cmp       ip, #0
        beq       5f
    3:
        and       ip, ip, r3
        cmn       ip, #1
        beq       4f
        vld2.8    {d4-d5}, [r0]
        vmvn      d7, d3
        vshr.u8   d17, d4, #5
        vshl.i8   d18, d4, #3
        vand      d16, d5, d6
        vsli.8    d17, d5, #3
        vmull.u8  q11, d0, d3
        vmull.u8  q12, d1, d3
        vmull.u8  q13, d2, d3
        vsri.8    d16, d16, #5
        vsri.8    d18, d18, #5
        vshl.i8   d17, d17, #2
        vmlal.u8  q11, d16, d7
        vsri.8    d17, d17, #6
        vmlal.u8  q13, d18, d7
        vmlal.u8  q12, d17, d7
        vadd.i16  q11, q11, q15
        vadd.i16  q12, q12, q15
        vadd.i16  q13, q13, q15",
        narrow_rgb!(),
        "
    4:",
        pack_565!(),
        "
        vst2.8    {d4-d5}, [r0]
    5:
        add       r0, r0, #16
        subs      r2, r2, #1
        bne       2b
        bx        lr",
        options(raw)
    );
}

// r0 = dst, r1 = A8, r2 = blocks, r3 = color in destination order.
// Round coverage * alpha before blending. A zero effective alpha must
// preserve all four destination bytes, even inside a mixed block.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn coverage(dst: *mut u8, src: *const u8, blocks: usize, color: u32) {
    naked_asm!(
        "
        vdup.32   d4, r3
        vdup.8    d16, d4[0]
        vdup.8    d17, d4[1]
        vdup.8    d18, d4[2]
        vdup.8    d20, d4[3]
        vmov.i16  q15, #128
    2:
        vld1.8    {d6}, [r1]!
        vmov      r3, ip, d6
        orr       r3, r3, ip
        cmp       r3, #0
        beq       4f
        vmull.u8  q14, d6, d20
        vrshr.u16 q11, q14, #8
        vraddhn.u16 d6, q14, q11
        vmov      r3, ip, d6
        orr       r3, r3, ip
        cmp       r3, #0
        beq       4f
        vld4.8    {d0-d3}, [r0]
        vmvn      d7, d6
        vmull.u8  q11, d16, d6
        vmull.u8  q12, d17, d6
        vmull.u8  q13, d18, d6
        vceq.i8   d4, d6, #0
        vmlal.u8  q11, d0, d7
        vmlal.u8  q12, d1, d7
        vmlal.u8  q13, d2, d7
        vorn      d3, d3, d4
        vadd.i16  q11, q11, q15
        vadd.i16  q12, q12, q15
        vadd.i16  q13, q13, q15",
        narrow_rgb!(),
        "
        vst4.8    {d0-d3}, [r0]
    4:
        add       r0, r0, #32
        subs      r2, r2, #1
        bne       2b
        bx        lr",
        options(raw)
    );
}

// Opaque color (alpha == 255): effective alpha equals raw coverage, so
// skip the multiply-round pass and store full-coverage blocks with vst1.8.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn coverage_opaque(
    dst: *mut u8,
    src: *const u8,
    blocks: usize,
    color: u32,
) {
    naked_asm!(
        "
        vdup.32   d28, r3
        vdup.32   d29, r3
        vdup.8    d16, d28[0]
        vdup.8    d17, d28[1]
        vdup.8    d18, d28[2]
        vmov.i16  q15, #128
    2:
        vld1.8    {d6}, [r1]!
        vmov      r3, ip, d6
        cmp       r3, #0
        bne       3f
        cmp       ip, #0
        beq       4f
    3:
        and       ip, ip, r3
        cmn       ip, #1
        beq       5f
        vld4.8    {d0-d3}, [r0]
        vmvn      d7, d6
        vmull.u8  q11, d16, d6
        vmull.u8  q12, d17, d6
        vmull.u8  q13, d18, d6
        vceq.i8   d4, d6, #0
        vmlal.u8  q11, d0, d7
        vmlal.u8  q12, d1, d7
        vmlal.u8  q13, d2, d7
        vorn      d3, d3, d4
        vadd.i16  q11, q11, q15
        vadd.i16  q12, q12, q15
        vadd.i16  q13, q13, q15",
        narrow_rgb!(),
        "
        vst4.8    {d0-d3}, [r0]
    4:
        add       r0, r0, #32
        subs      r2, r2, #1
        bne       2b
        bx        lr
    5:
        vst1.8    {d28-d29}, [r0]!
        vst1.8    {d28-d29}, [r0]!
        subs      r2, r2, #1
        bne       2b
        bx        lr",
        options(raw)
    );
}

// Repeating the packed tint every four bytes avoids deinterleaving RGBA.
#[unsafe(naked)]
pub(super) unsafe extern "C" fn modulate(
    colors: *mut u32,
    blocks: usize,
    tint: u32,
    src: *const u8,
) {
    naked_asm!(
        "
        vdup.32   d4, r2
        vmov.i16  q15, #128
    2:
        vld1.8    {d0-d3}, [r3]!
        vmull.u8  q11, d0, d4
        vmull.u8  q12, d1, d4
        vmull.u8  q13, d2, d4
        vmull.u8  q14, d3, d4
        vadd.i16  q11, q11, q15
        vadd.i16  q12, q12, q15
        vadd.i16  q13, q13, q15
        vadd.i16  q14, q14, q15
        vsra.u16  q14, q14, #8",
        narrow_rgb!(),
        "
        vshrn.i16 d3, q14, #8
        vst1.8    {d0-d3}, [r0]!
        subs      r1, r1, #1
        bne       2b
        bx        lr",
        options(raw)
    );
}

#[unsafe(naked)]
pub(super) unsafe extern "C" fn alpha(colors: *mut u32, blocks: usize, alpha: u32, src: *const u8) {
    naked_asm!(
        "
        vdup.8    d4, r2
        vmov.i16  q15, #128
    2:
        vld4.8    {d0-d3}, [r3]!
        vmull.u8  q11, d3, d4
        vadd.i16  q11, q11, q15
        vsra.u16  q11, q11, #8
        vshrn.i16 d3, q11, #8
        vst4.8    {d0-d3}, [r0]!
        subs      r1, r1, #1
        bne       2b
        bx        lr",
        options(raw)
    );
}

// Compute 8 pixels of exact-magic Gouraud color directly in deinterleaved
// d20..d23 and blend into dst without an intermediate stack buffer round-trip.
macro_rules! gouraud_channel {
    ($qvec:literal, $lo:literal, $hi:literal, $step_lane:literal, $dst_d:literal) => {
        concat!(
            "vmull.u32 q8, ",
            $lo,
            ", d8\n",
            "vmull.u32 q9, ",
            $hi,
            ", d8\n",
            "vdup.32   q14, ",
            $step_lane,
            "\n",
            "vadd.i32  ",
            $qvec,
            ", ",
            $qvec,
            ", q14\n",
            "vuzp.32   q8, q9\n",
            "vshl.u32  q9, q9, q6\n",
            "vmovn.i32 d24, q9\n",
            "vmull.u32 q8, ",
            $lo,
            ", d8\n",
            "vmull.u32 q9, ",
            $hi,
            ", d8\n",
            "vadd.i32  ",
            $qvec,
            ", ",
            $qvec,
            ", q14\n",
            "vuzp.32   q8, q9\n",
            "vshl.u32  q9, q9, q6\n",
            "vmovn.i32 d25, q9\n",
            "vmovn.i16 ",
            $dst_d,
            ", q12\n",
        )
    };
}

// r0 = dst, r1 = blocks (> 0, 8 px/block), r2 = &mut [u32; 4] num,
// r3 = &[u32; 4] step, [sp+0] = magic, [sp+4] = neg_shift,
// [sp+8] = const_alpha (1..=255 for constant alpha, or u32::MAX for varying).
macro_rules! gouraud_blend {
    ($name:ident, $r_dst:literal, $b_dst:literal) => {
        #[unsafe(naked)]
        pub(super) unsafe extern "C" fn $name(
            dst: *mut u8,
            blocks: usize,
            num: *mut [u32; 4],
            step: *const [u32; 4],
            magic: u32,
            neg_shift: u32,
            const_alpha: u32,
        ) {
            naked_asm!(
                "
                push      {r4-r7, lr}
                vpush     {d8-d13}
                ldr       r4, [sp, #68]
                ldr       r5, [sp, #72]
                ldr       r6, [sp, #76]
                vdup.32   d8, r4
                vdup.32   q6, r5
                mov       r7, #0
                vmov.32   d26[0], r7
                mov       r7, #1
                vmov.32   d26[1], r7
                mov       r7, #2
                vmov.32   d27[0], r7
                mov       r7, #3
                vmov.32   d27[1], r7
                vld1.32   {q5}, [r3]
                vld1.32   {q14}, [r2]
                vdup.32   q0, d28[0]
                vdup.32   q12, d10[0]
                vmla.i32  q0, q12, q13
                vdup.32   q1, d28[1]
                vdup.32   q12, d10[1]
                vmla.i32  q1, q12, q13
                vdup.32   q2, d29[0]
                vdup.32   q12, d11[0]
                vmla.i32  q2, q12, q13
                vdup.32   q3, d29[1]
                vdup.32   q12, d11[1]
                vmla.i32  q3, q12, q13
                vshl.i32  q5, q5, #2
                vmov.i16  q15, #128
                cmp       r6, #255
                beq       5f
                bhi       3f
                vdup.8    d23, r6
            2:",
                gouraud_channel!("q0", "d0", "d1", "d10[0]", $r_dst),
                gouraud_channel!("q1", "d2", "d3", "d10[1]", "d21"),
                gouraud_channel!("q2", "d4", "d5", "d11[0]", $b_dst),
                "
                vld4.8    {d16-d19}, [r0]
                vmvn      d24, d23
                vmull.u8  q13, d20, d23
                vmlal.u8  q13, d16, d24
                vmull.u8  q14, d21, d23
                vmlal.u8  q14, d17, d24
                vadd.i16  q13, q13, q15
                vadd.i16  q14, q14, q15
                vsra.u16  q13, q13, #8
                vsra.u16  q14, q14, #8
                vshrn.i16 d16, q13, #8
                vshrn.i16 d17, q14, #8
                vmull.u8  q13, d22, d23
                vmlal.u8  q13, d18, d24
                vadd.i16  q13, q13, q15
                vsra.u16  q13, q13, #8
                vshrn.i16 d18, q13, #8
                vmov.i8   d19, #255
                vst4.8    {d16-d19}, [r0]!
                subs      r1, r1, #1
                bne       2b
                b         4f
            5:
                vmov.i8   d23, #255
            6:",
                gouraud_channel!("q0", "d0", "d1", "d10[0]", $r_dst),
                gouraud_channel!("q1", "d2", "d3", "d10[1]", "d21"),
                gouraud_channel!("q2", "d4", "d5", "d11[0]", $b_dst),
                "
                vst4.8    {d20-d23}, [r0]!
                subs      r1, r1, #1
                bne       6b
                b         4f
            3:",
                gouraud_channel!("q0", "d0", "d1", "d10[0]", $r_dst),
                gouraud_channel!("q1", "d2", "d3", "d10[1]", "d21"),
                gouraud_channel!("q2", "d4", "d5", "d11[0]", $b_dst),
                gouraud_channel!("q3", "d6", "d7", "d11[1]", "d23"),
                "
                vld4.8    {d16-d19}, [r0]
                vmvn      d24, d23
                vceq.i8   d25, d23, #0
                vmull.u8  q13, d20, d23
                vmlal.u8  q13, d16, d24
                vmull.u8  q14, d21, d23
                vmlal.u8  q14, d17, d24
                vadd.i16  q13, q13, q15
                vadd.i16  q14, q14, q15
                vsra.u16  q13, q13, #8
                vsra.u16  q14, q14, #8
                vshrn.i16 d16, q13, #8
                vshrn.i16 d17, q14, #8
                vmull.u8  q13, d22, d23
                vmlal.u8  q13, d18, d24
                vadd.i16  q13, q13, q15
                vsra.u16  q13, q13, #8
                vshrn.i16 d18, q13, #8
                vorn      d19, d19, d25
                vst4.8    {d16-d19}, [r0]!
                subs      r1, r1, #1
                bne       3b
            4:
                vst1.32   {d0[0]}, [r2]!
                vst1.32   {d2[0]}, [r2]!
                vst1.32   {d4[0]}, [r2]!
                vst1.32   {d6[0]}, [r2]
                vpop      {d8-d13}
                pop       {r4-r7, lr}
                bx        lr",
                options(raw)
            );
        }
    };
}

gouraud_blend!(gouraud_blend_rgba, "d20", "d22");
gouraud_blend!(gouraud_blend_argb, "d22", "d20");
