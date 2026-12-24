//! A clipped band reuses the same horizontal source columns across rows.
//! Each four-pixel group looks up 16 bytes in one eight-texel window.

use super::kernels;
use core::arch::naked_asm;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Window {
    offset: usize,
    indices: [u32; 4],
}

#[derive(Clone, Copy)]
pub(crate) struct Nearest {
    windows: [Window; crate::SPAN / 4],
    width: usize,
    groups: usize,
}

impl Nearest {
    pub(crate) const MIN_PIXELS: usize = 16;

    pub(crate) fn new(width: usize, columns: &[i32]) -> Option<Self> {
        if width < 8 || columns.len() < Self::MIN_PIXELS {
            return None;
        }
        let groups = columns.len() / 4;
        let mut plan = Self {
            windows: [Window::default(); crate::SPAN / 4],
            width,
            groups,
        };
        for (window, cols) in plan.windows[..groups]
            .iter_mut()
            .zip(columns.as_chunks::<4>().0)
        {
            let start = (*cols.iter().min().unwrap() as usize).min(width - 8);
            window.offset = start * 4;
            for (index, &x) in window.indices.iter_mut().zip(cols) {
                let relative = (x as usize).wrapping_sub(start);
                if relative >= 8 {
                    return None;
                }
                *index = 0x0302_0100 + relative as u32 * 0x0404_0404;
            }
        }
        Some(plan)
    }

    #[inline]
    pub(crate) fn blend_len(&self) -> usize {
        self.groups / 2 * 8
    }

    #[inline]
    pub(crate) fn blend(&self, row: &[[u8; 4]], dst: &mut [[u8; 4]], argb: bool) -> usize {
        let count = self.blend_len();
        assert!(row.len() >= self.width && dst.len() >= count);
        let kernel = if argb {
            kernels::nearest_argb
        } else {
            kernels::nearest_rgba
        };
        // SAFETY: Each block uses two complete windows and eight disjoint
        // destination pixels. The constructor bounds the 32-byte loads within
        // the row and requires at least two blocks. Pixels need byte alignment.
        unsafe {
            kernel(
                dst.as_mut_ptr().cast(),
                row.as_ptr().cast(),
                self.windows.as_ptr().cast(),
                count / 8,
            )
        };
        count
    }

    #[inline]
    pub(crate) fn gather(&self, row: &[[u8; 4]], dst: &mut [u32]) -> usize {
        let count = self.groups * 4;
        assert!(row.len() >= self.width && dst.len() >= count);
        // SAFETY: Offset is at most (width - 8) * 4. The checked slices
        // cover every 32-byte load and the four outputs per window.
        unsafe {
            gather(
                row.as_ptr().cast(),
                self.windows.as_ptr(),
                dst.as_mut_ptr(),
                self.groups,
            )
        };
        count
    }
}

#[unsafe(naked)]
unsafe extern "C" fn gather(src: *const u8, windows: *const Window, dst: *mut u32, groups: usize) {
    naked_asm!(
        "
    2:
        ldr       ip, [r1], #4
        add       ip, r0, ip
        vld1.8    {d0-d1}, [r1]!
        vld1.8    {d16-d19}, [ip]
        subs      r3, r3, #1
        vtbl.8    d2, {d16-d19}, d0
        vtbl.8    d3, {d16-d19}, d1
        vst1.8    {d2-d3}, [r2]!
        bne       2b
        bx        lr",
        options(raw)
    );
}
