//! Deterministic software rasterizer: executes the core DrawList (spec.ts
//! "DRAWLIST op format") over an RGBA8, BGRA8, or RGB565 framebuffer.
//! DrawList coordinates remain logical; [`render_scaled`] maps them directly
//! onto an integer-scaled physical surface without first rasterizing a
//! low-resolution image.
//!
//! Determinism rules (byte-exact goldens depend on this):
//!   - Color math is INTEGER (u32/i64) everywhere: blending, gouraud triangle
//!     interpolation, texture modulation.
//!   - Triangle coverage uses exact integer edge functions evaluated at
//!     doubled pixel-center coordinates (vertex coords are i16 integers, so
//!     nothing ever rounds).
//!   - The only f32 involved is gradient/texture-coordinate interpolation —
//!     plain IEEE-754 add/mul/div on finite values (identical on every
//!     platform; no transcendental calls, no NaN paths: every divisor is
//!     checked > 0 first).

#![no_std]

extern crate alloc;

use core::mem::MaybeUninit;
use pocket_drivers::DamageRect;
use pocket_drivers::RenderResources;
use pocket_drivers::TexView;
use pocket_spec::{self as spec, draw_op};

pub mod abi;
pub(crate) mod fast;
pub(crate) mod gray;
mod gray_texture;
pub mod incremental;
pub(crate) mod rgb565;
pub(crate) mod scene;
mod span;
mod surface;
#[cfg(test)]
mod differential_tests;
#[cfg(test)]
mod reference;
#[cfg(test)]
mod triangle_tests;
pub use incremental::{
    render_scaled_argb_incremental, render_scaled_incremental, render_scaled_rgb565_incremental,
};
pub use surface::{
    render_operation, render_surface, render_surface_regions, OperationResources, RasterQuality,
    RasterRenderer,
};

use rgb565::{ExactPair, FillBlender};
use scene::{band_range_mask, run_region, SceneIndex, StripDraw};

pub const MAX_RENDER_SCALE: u32 = 4;

/// Integer clip rect: x0/y0 inclusive, x1/y1 exclusive.
#[derive(Clone, Copy)]
pub(crate) struct Clip {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

impl Clip {
    #[inline]
    pub fn intersect(&self, o: Clip) -> Clip {
        Clip {
            x0: self.x0.max(o.x0),
            y0: self.y0.max(o.y0),
            x1: self.x1.min(o.x1),
            y1: self.y1.min(o.y1),
        }
    }
}

// ---- word decoding & exact division-free integer math ------------------------

#[inline]
fn xy(word: u32, scale: i32) -> (i32, i32) {
    let (x, y) = pocket_render::xy(word);
    (x * scale, y * scale)
}

#[inline]
fn wh(word: u32, scale: i32) -> (i32, i32) {
    let (width, height) = pocket_render::wh(word);
    (width * scale, height * scale)
}

#[inline(always)]
pub(crate) fn channels(color: u32) -> (u32, u32, u32, u32) {
    (
        color & 0xff,
        (color >> 8) & 0xff,
        (color >> 16) & 0xff,
        color >> 24,
    )
}

/// Exact `(x + 127) / 255` for all integers `0 <= x <= 65279` (`255 * 255 = 65025`)
/// without hardware division.
#[inline(always)]
pub(crate) const fn div255(x: u32) -> u32 {
    let t = x + 128;
    (t + (t >> 8)) >> 8
}

#[inline(always)]
fn pixel_bytes<const ARGB: bool>(r: u32, g: u32, b: u32) -> [u8; 4] {
    if ARGB {
        [b as u8, g as u8, r as u8, 255]
    } else {
        [r as u8, g as u8, b as u8, 255]
    }
}

#[inline(always)]
fn pixel_le_word<const ARGB: bool>(r: u32, g: u32, b: u32) -> u32 {
    let (c0, c2) = if ARGB { (b, r) } else { (r, b) };
    (c0 | (g << 8) | (c2 << 16) | 0xff00_0000).to_le()
}

/// `bytes` as its whole native words of `T` when it starts and ends on a `T`
/// boundary.
#[inline]
pub(crate) fn aligned_words<T: Word>(bytes: &[u8]) -> Option<&[T]> {
    let (before, words, after) = unsafe { bytes.align_to::<T>() };
    (before.is_empty() && after.is_empty()).then_some(words)
}

/// [`aligned_words`] for writing.
#[inline]
pub(crate) fn aligned_words_mut<T: Word>(bytes: &mut [u8]) -> Option<&mut [T]> {
    let (before, words, after) = unsafe { bytes.align_to_mut::<T>() };
    (before.is_empty() && after.is_empty()).then_some(words)
}

pub(crate) trait Word: Copy {}
impl Word for u16 {}
impl Word for u32 {}

#[inline]
pub(crate) fn fill_opaque_span<const ARGB: bool>(span: &mut [u8], r: u32, g: u32, b: u32) {
    debug_assert_eq!(span.len() & 3, 0);
    let bytes = pixel_bytes::<ARGB>(r, g, b);
    if bytes[0] == bytes[1] && bytes[1] == bytes[2] && bytes[2] == bytes[3] {
        span.fill(bytes[0]);
        return;
    }
    if (span.as_ptr() as usize) & 3 == 0 {
        let pixel = u32::from_ne_bytes(bytes);
        let words = unsafe {
            core::slice::from_raw_parts_mut(span.as_mut_ptr().cast::<u32>(), span.len() / 4)
        };
        words.fill(pixel);
    } else {
        for px in span.as_chunks_mut::<4>().0.iter_mut() {
            px.copy_from_slice(&bytes);
        }
    }
}

#[inline]
pub(crate) fn fill_opaque_rgb565_bytes(span: &mut [u8], color: u16) {
    let [low, high] = color.to_le_bytes();
    if low == high {
        span.fill(low);
        return;
    }
    let ptr = span.as_ptr() as usize;
    if (ptr & 1) == 0 {
        // 16-bit aligned: align head to 32 bits, fill 2 pixels per u32, write tail.
        let mut words16 =
            unsafe { core::slice::from_raw_parts_mut(span.as_mut_ptr().cast::<u16>(), span.len() / 2) };
        let c_le = color.to_le();
        if !words16.is_empty() && ((words16.as_ptr() as usize) & 2) != 0 {
            words16[0] = c_le;
            words16 = &mut words16[1..];
        }
        let pair_len = words16.len() / 2;
        if pair_len > 0 {
            let pair_word = (c_le as u32) | ((c_le as u32) << 16);
            let words32 = unsafe {
                core::slice::from_raw_parts_mut(words16.as_mut_ptr().cast::<u32>(), pair_len)
            };
            words32.fill(pair_word);
        }
        if (words16.len() & 1) != 0 {
            words16[words16.len() - 1] = c_le;
        }
    } else {
        for pixel in span.as_chunks_mut::<2>().0.iter_mut() {
            *pixel = [low, high];
        }
    }
}

// ---- 32-bit SWAR RGBA / ARGB / Premultiplied & LUT RGB565 helpers -----------

#[inline(always)]
pub(crate) fn blend_rgba_pixel<const ARGB: bool>(
    pixel: &mut [u8; 4],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    let (ri, gi, bi, ai) = if ARGB { (2, 1, 0, 3) } else { (0, 1, 2, 3) };
    if a >= 255 {
        pixel[ri] = r as u8;
        pixel[gi] = g as u8;
        pixel[bi] = b as u8;
        pixel[ai] = 255;
        return;
    }
    if a == 0 {
        return;
    }
    let ia = 255 - a;
    pixel[ri] = div255(r * a + pixel[ri] as u32 * ia) as u8;
    pixel[gi] = div255(g * a + pixel[gi] as u32 * ia) as u8;
    pixel[bi] = div255(b * a + pixel[bi] as u32 * ia) as u8;
    pixel[ai] = 255;
}

#[inline(always)]
fn swar_blend_rgba_le<const ARGB: bool>(dst_le: u32, r: u32, g: u32, b: u32, a: u32) -> u32 {
    let (c0, c2) = if ARGB { (b, r) } else { (r, b) };
    if a >= 255 {
        return (c0 | (g << 8) | (c2 << 16) | 0xff00_0000).to_le();
    }
    if a == 0 {
        return dst_le;
    }
    let d = u32::from_le(dst_le);
    let ia = 255 - a;
    let t_rb = (c0 | (c2 << 16)) * a + (d & 0x00ff_00ff) * ia + 0x0080_0080;
    let out_rb = ((t_rb + ((t_rb >> 8) & 0x00ff_00ff)) >> 8) & 0x00ff_00ff;
    let out_g = div255(g * a + ((d >> 8) & 0xff) * ia);
    (out_rb | (out_g << 8) | 0xff00_0000).to_le()
}

#[inline]
pub(crate) fn blend_rgba_fill_span<const ARGB: bool>(
    span: &mut [u8],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    if span.is_empty() || a == 0 {
        return;
    }
    if a >= 255 {
        fill_opaque_span::<ARGB>(span, r, g, b);
        return;
    }
    #[cfg(pocket_simd_fill)]
    {
        let mut color = pixel_bytes::<ARGB>(r, g, b);
        color[3] = a as u8;
        let done = span::fill_prefix(span, color);
        // A clipped row can start at any byte. Use the same packed arithmetic
        // for the whole short row or the final partial block.
        for pixel in span[done * 4..].as_chunks_mut::<4>().0 {
            let dst = u32::from_ne_bytes(*pixel);
            *pixel = swar_blend_rgba_le::<ARGB>(dst, r, g, b, a).to_ne_bytes();
        }
    }
    #[cfg(not(pocket_simd_fill))]
    blend_rgba_fill_portable::<ARGB>(span, r, g, b, a);
}

#[cfg(any(test, not(pocket_simd_fill)))]
#[inline]
fn blend_rgba_fill_portable<const ARGB: bool>(span: &mut [u8], r: u32, g: u32, b: u32, a: u32) {
    if let Some(words) = aligned_words_mut::<u32>(span) {
        let ia = 255 - a;
        let (c0, c2) = if ARGB { (b, r) } else { (r, b) };
        let sa_rb = (c0 | (c2 << 16)) * a + 0x0080_0080;
        let sa_g = g * a + 128;
        for w in words {
            let d = u32::from_le(*w);
            let t_rb = sa_rb + (d & 0x00ff_00ff) * ia;
            let out_rb = ((t_rb + ((t_rb >> 8) & 0x00ff_00ff)) >> 8) & 0x00ff_00ff;
            let t_g = sa_g + ((d >> 8) & 0xff) * ia;
            let out_g = (t_g + (t_g >> 8)) >> 8;
            *w = (out_rb | (out_g << 8) | 0xff00_0000).to_le();
        }
    } else {
        for pixel in span.as_chunks_mut::<4>().0.iter_mut() {
            blend_rgba_pixel::<ARGB>(pixel, r, g, b, a);
        }
    }
}

#[inline]
pub(crate) fn blend_rgba_span_colors<const ARGB: bool>(span: &mut [u8], colors: &[u32]) {
    #[cfg(pocket_simd_blend)]
    {
        // The kernel already classifies alpha. Blend the remaining 0..7
        // pixels directly without a second pass over their alpha bytes.
        let done = span::blend_prefix::<ARGB>(span, span::rgba_bytes(colors));
        if done < colors.len() {
            blend_rgba_pixels::<ARGB>(&mut span[done * 4..], &colors[done..]);
        }
    }
    #[cfg(not(pocket_simd_blend))]
    blend_rgba_colors_portable::<ARGB>(span, colors);
}

#[inline]
fn blend_rgba_pixels<const ARGB: bool>(span: &mut [u8], colors: &[u32]) {
    for (pixel, &color) in span.as_chunks_mut::<4>().0.iter_mut().zip(colors) {
        let (r, g, b, a) = channels(color);
        blend_rgba_pixel::<ARGB>(pixel, r, g, b, a);
    }
}

#[cfg(any(test, not(pocket_simd_blend)))]
#[inline]
fn blend_rgba_colors_portable<const ARGB: bool>(span: &mut [u8], colors: &[u32]) {
    if colors.is_empty() {
        return;
    }
    let mut or_c = 0u32;
    let mut and_c = u32::MAX;
    for &c in colors {
        or_c |= c;
        and_c &= c;
    }
    if (or_c >> 24) == 0 {
        return;
    }
    if let Some(words) = aligned_words_mut::<u32>(span) {
        if (and_c >> 24) == 255 {
            if ARGB {
                for (w, &color) in words.iter_mut().zip(colors) {
                    let r = color & 0xff;
                    let g_ = color & 0x0000_ff00;
                    let b = (color >> 16) & 0xff;
                    *w = (b | g_ | (r << 16) | 0xff00_0000).to_le();
                }
            } else {
                for (w, &color) in words.iter_mut().zip(colors) {
                    *w = color.to_le();
                }
            }
            return;
        }
        for (w, &color) in words.iter_mut().zip(colors) {
            let a = color >> 24;
            if a == 0 {
                continue;
            }
            let r = color & 0xff;
            let g = (color >> 8) & 0xff;
            let b = (color >> 16) & 0xff;
            if a >= 255 {
                *w = pixel_le_word::<ARGB>(r, g, b);
            } else {
                *w = swar_blend_rgba_le::<ARGB>(*w, r, g, b, a);
            }
        }
    } else {
        blend_rgba_pixels::<ARGB>(span, colors);
    }
}

#[inline]
pub(crate) fn blend_coverage_rgba_span<const ARGB: bool>(
    span: &mut [u8],
    coverages: &[u8],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    if coverages.is_empty() || a == 0 {
        return;
    }
    #[cfg(pocket_simd_blend)]
    let (span, coverages) = {
        let mut color = pixel_bytes::<ARGB>(r, g, b);
        color[3] = a.min(255) as u8;
        let done = span::coverage_prefix(span, coverages, color);
        if done == coverages.len() {
            return;
        }
        (&mut span[4 * done..], &coverages[done..])
    };
    let mut or_c = 0u8;
    let mut and_c = 0xffu8;
    for &c in coverages {
        or_c |= c;
        and_c &= c;
    }
    if or_c == 0 {
        return;
    }
    if and_c == 255 {
        blend_rgba_fill_span::<ARGB>(span, r, g, b, a);
        return;
    }
    if let Some(words) = aligned_words_mut::<u32>(span) {
        let solid = pixel_le_word::<ARGB>(r, g, b);
        let len = coverages.len();
        let mut i = 0usize;
        if a >= 255 {
            while i < len {
                while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
                    i += 4;
                }
                if i >= len {
                    break;
                }
                let cov = coverages[i] as u32;
                if cov >= 255 {
                    words[i] = solid;
                } else if cov != 0 {
                    words[i] = swar_blend_rgba_le::<ARGB>(words[i], r, g, b, cov);
                }
                i += 1;
            }
        } else {
            while i < len {
                while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
                    i += 4;
                }
                if i >= len {
                    break;
                }
                let cov = coverages[i] as u32;
                if cov != 0 {
                    let eff_a = div255(a * cov);
                    if eff_a != 0 {
                        words[i] = swar_blend_rgba_le::<ARGB>(words[i], r, g, b, eff_a);
                    }
                }
                i += 1;
            }
        }
    } else {
        for (px, &cov) in span.as_chunks_mut::<4>().0.iter_mut().zip(coverages) {
            if cov != 0 {
                let eff_a = if a >= 255 { cov as u32 } else { div255(a * cov as u32) };
                blend_rgba_pixel::<ARGB>(px, r, g, b, eff_a);
            }
        }
    }
}

/// 256-byte precomputed exact RGB565 channel blend lookup table for constant-color
/// translucent spans and rectangles (zero multiplies and zero divisions per pixel).
pub(crate) struct Rgb565BlendLut {
    r: [u16; 32],
    g: [u16; 64],
    b: [u16; 32],
}

impl Rgb565BlendLut {
    #[inline]
    pub fn new(r: u32, g: u32, b: u32, a: u32) -> Self {
        let ia = 255 - a;
        let ra = r * a;
        let ga = g * a;
        let ba = b * a;
        let mut lut_r = [0u16; 32];
        let mut lut_g = [0u16; 64];
        let mut lut_b = [0u16; 32];
        let mut i = 0u32;
        while i < 32 {
            let d = (i << 3) | (i >> 2);
            lut_r[i as usize] = ((div255(ra + d * ia) & 0xf8) << 8) as u16;
            lut_b[i as usize] = (div255(ba + d * ia) >> 3) as u16;
            i += 1;
        }
        let mut j = 0u32;
        while j < 64 {
            let d = (j << 2) | (j >> 4);
            lut_g[j as usize] = ((div255(ga + d * ia) & 0xfc) << 3) as u16;
            j += 1;
        }
        Self {
            r: lut_r,
            g: lut_g,
            b: lut_b,
        }
    }

    #[inline(always)]
    pub fn blend_native(&self, px: u16) -> u16 {
        self.r[(px >> 11) as usize]
            | self.g[((px >> 5) & 0x3f) as usize]
            | self.b[(px & 0x1f) as usize]
    }
}

#[inline]
pub(crate) fn blend_rgb565_lut_native(pixels: &mut [u16], lut: &Rgb565BlendLut) {
    let mut slice = pixels;
    if !slice.is_empty() && ((slice.as_ptr() as usize) & 2) != 0 {
        slice[0] = lut.blend_native(slice[0]);
        slice = &mut slice[1..];
    }
    let pairs = slice.len() / 2;
    if pairs > 0 {
        let words32 =
            unsafe { core::slice::from_raw_parts_mut(slice.as_mut_ptr().cast::<u32>(), pairs) };
        for w in words32 {
            let pair = u32::from_le(*w);
            let p0 = lut.blend_native(pair as u16) as u32;
            let p1 = lut.blend_native((pair >> 16) as u16) as u32;
            *w = (p0 | (p1 << 16)).to_le();
        }
    }
    if (slice.len() & 1) != 0 {
        let last = slice.len() - 1;
        slice[last] = lut.blend_native(slice[last]);
    }
}

#[inline]
pub(crate) fn blend_rgb565_lut_words(words_le: &mut [u16], lut: &Rgb565BlendLut) {
    let mut slice = words_le;
    if !slice.is_empty() && ((slice.as_ptr() as usize) & 2) != 0 {
        slice[0] = lut.blend_native(u16::from_le(slice[0])).to_le();
        slice = &mut slice[1..];
    }
    let pairs = slice.len() / 2;
    if pairs > 0 {
        let words32 =
            unsafe { core::slice::from_raw_parts_mut(slice.as_mut_ptr().cast::<u32>(), pairs) };
        for w in words32 {
            let pair = u32::from_le(*w);
            let p0 = lut.blend_native(pair as u16) as u32;
            let p1 = lut.blend_native((pair >> 16) as u16) as u32;
            *w = (p0 | (p1 << 16)).to_le();
        }
    }
    if (slice.len() & 1) != 0 {
        let last = slice.len() - 1;
        slice[last] = lut.blend_native(u16::from_le(slice[last])).to_le();
    }
}

#[inline]
pub(crate) fn blend_rgb565_lut_bytes(span: &mut [u8], lut: &Rgb565BlendLut) {
    for px in span.as_chunks_mut::<2>().0.iter_mut() {
        *px = lut.blend_native(u16::from_le_bytes(*px)).to_le_bytes();
    }
}

const RGB565_LUT_MIN_PIXELS: usize = 192;

// A LUT is shared across the clipped rectangle, but SIMD restarts on each row.
#[inline]
fn use_rgb565_lut(row_pixels: usize, rows: usize) -> bool {
    #[cfg(pocket_simd_blend)]
    if span::prefer_fill_565(row_pixels) {
        return false;
    }
    row_pixels * rows >= RGB565_LUT_MIN_PIXELS
}

#[inline]
pub(crate) fn blend_rgb565_fill_native(
    pixels: &mut [u16],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    #[cfg(pocket_simd_blend)]
    let pixels = {
        let done = span::fill_565(pixels, [r as u8, g as u8, b as u8, a as u8]);
        &mut pixels[done..]
    };
    blend_rgb565_fill_scalar(pixels, r, g, b, a);
}

#[inline]
fn blend_rgb565_fill_scalar(pixels: &mut [u16], r: u32, g: u32, b: u32, a: u32) {
    let ia = 255 - a;
    let sr_a = r * a + 128;
    let sg_a = g * a + 128;
    let sb_a = b * a + 128;
    for px in pixels {
        let (dr, dg, db) = unpack_rgb565(*px);
        let tr = sr_a + dr * ia;
        let tg = sg_a + dg * ia;
        let tb = sb_a + db * ia;
        let or = (tr + (tr >> 8)) >> 8;
        let og = (tg + (tg >> 8)) >> 8;
        let ob = (tb + (tb >> 8)) >> 8;
        *px = pack_rgb565(or, og, ob);
    }
}

#[inline]
pub(crate) fn blend_rgb565_fill_words_le(
    words_le: &mut [u16],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    #[cfg(pocket_simd_blend)]
    let words_le = {
        let done = span::fill_565(words_le, [r as u8, g as u8, b as u8, a as u8]);
        &mut words_le[done..]
    };
    let ia = 255 - a;
    let sr_a = r * a + 128;
    let sg_a = g * a + 128;
    let sb_a = b * a + 128;
    for w in words_le {
        let (dr, dg, db) = unpack_rgb565(u16::from_le(*w));
        let tr = sr_a + dr * ia;
        let tg = sg_a + dg * ia;
        let tb = sb_a + db * ia;
        let or = (tr + (tr >> 8)) >> 8;
        let og = (tg + (tg >> 8)) >> 8;
        let ob = (tb + (tb >> 8)) >> 8;
        *w = pack_rgb565(or, og, ob).to_le();
    }
}

#[inline]
pub(crate) fn blend_coverage_rgb565_native(
    pixels: &mut [u16],
    coverages: &[u8],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    let mut or_c = 0u8;
    let mut and_c = 0xffu8;
    for &c in coverages {
        or_c |= c;
        and_c &= c;
    }
    if or_c == 0 {
        return;
    }
    if and_c == 255 {
        if a >= 255 {
            pixels.fill(pack_rgb565(r, g, b));
        } else if use_rgb565_lut(pixels.len(), 1) {
            let lut = Rgb565BlendLut::new(r, g, b, a);
            blend_rgb565_lut_native(pixels, &lut);
        } else {
            blend_rgb565_fill_native(pixels, r, g, b, a);
        }
        return;
    }
    let solid = pack_rgb565(r, g, b);
    let len = coverages.len();
    let mut i = 0usize;
    if a >= 255 {
        while i < len {
            while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
                i += 4;
            }
            if i >= len {
                break;
            }
            let cov = coverages[i] as u32;
            if cov >= 255 {
                pixels[i] = solid;
            } else if cov != 0 {
                pixels[i] = blend_rgb565_branchless(pixels[i], r, g, b, cov);
            }
            i += 1;
        }
    } else {
        while i < len {
            while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
                i += 4;
            }
            if i >= len {
                break;
            }
            let cov = coverages[i] as u32;
            if cov != 0 {
                let eff_a = div255(a * cov);
                if eff_a != 0 {
                    pixels[i] = blend_rgb565_branchless(pixels[i], r, g, b, eff_a);
                }
            }
            i += 1;
        }
    }
}

#[inline]
pub(crate) fn blend_coverage_rgb565_words(
    words_le: &mut [u16],
    coverages: &[u8],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    let mut or_c = 0u8;
    let mut and_c = 0xffu8;
    for &c in coverages {
        or_c |= c;
        and_c &= c;
    }
    if or_c == 0 {
        return;
    }
    if and_c == 255 {
        if a >= 255 {
            words_le.fill(pack_rgb565(r, g, b).to_le());
        } else if use_rgb565_lut(words_le.len(), 1) {
            let lut = Rgb565BlendLut::new(r, g, b, a);
            blend_rgb565_lut_words(words_le, &lut);
        } else {
            blend_rgb565_fill_words_le(words_le, r, g, b, a);
        }
        return;
    }
    let solid = pack_rgb565(r, g, b).to_le();
    let len = coverages.len();
    let mut i = 0usize;
    if a >= 255 {
        while i < len {
            while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
                i += 4;
            }
            if i >= len {
                break;
            }
            let cov = coverages[i] as u32;
            if cov >= 255 {
                words_le[i] = solid;
            } else if cov != 0 {
                words_le[i] =
                    blend_rgb565_branchless(u16::from_le(words_le[i]), r, g, b, cov).to_le();
            }
            i += 1;
        }
    } else {
        while i < len {
            while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
                i += 4;
            }
            if i >= len {
                break;
            }
            let cov = coverages[i] as u32;
            if cov != 0 {
                let eff_a = div255(a * cov);
                if eff_a != 0 {
                    words_le[i] =
                        blend_rgb565_branchless(u16::from_le(words_le[i]), r, g, b, eff_a).to_le();
                }
            }
            i += 1;
        }
    }
}

#[inline]
pub(crate) fn blend_coverage_rgb565_bytes(
    span: &mut [u8],
    coverages: &[u8],
    r: u32,
    g: u32,
    b: u32,
    a: u32,
) {
    let solid_bytes = pack_rgb565(r, g, b).to_le_bytes();
    let pixels = span.as_chunks_mut::<2>().0;
    let len = coverages.len();
    let mut i = 0usize;
    while i < len {
        while i + 4 <= len && coverages[i..i + 4] == [0, 0, 0, 0] {
            i += 4;
        }
        if i >= len {
            break;
        }
        let cov = coverages[i] as u32;
        if cov != 0 {
            let eff_a = if a >= 255 { cov } else { div255(a * cov) };
            if eff_a >= 255 {
                pixels[i] = solid_bytes;
            } else if eff_a != 0 {
                let mut v = u16::from_le_bytes(pixels[i]);
                blend_rgb565_pixel(&mut v, r, g, b, eff_a);
                pixels[i] = v.to_le_bytes();
            }
        }
        i += 1;
    }
}

#[inline(always)]
pub(crate) const fn bgr565_to_rgb565(px16: u16) -> u16 {
    ((px16 & 0x001f) << 11) | (px16 & 0x07e0) | ((px16 >> 11) & 0x001f)
}

#[inline]
fn blit_psm5650_to_rgb565_native(dst: &mut [u16], src: &[u8]) {
    if let Some(src16) = aligned_words::<u16>(src) {
        let mut i = 0usize;
        let len = dst.len();
        if (((dst.as_ptr() as usize) | (src16.as_ptr() as usize)) & 2) == 0 {
            let pairs = len / 2;
            let dst32 =
                unsafe { core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<u32>(), pairs) };
            let src32 =
                unsafe { core::slice::from_raw_parts(src16.as_ptr().cast::<u32>(), pairs) };
            for (d, &s) in dst32.iter_mut().zip(src32) {
                let w = u32::from_le(s);
                let swapped =
                    ((w & 0x001f_001f) << 11) | (w & 0x07e0_07e0) | ((w >> 11) & 0x001f_001f);
                *d = swapped.to_le();
            }
            i = pairs * 2;
        }
        while i < len {
            dst[i] = bgr565_to_rgb565(u16::from_le(src16[i]));
            i += 1;
        }
    } else {
        for (d, s) in dst.iter_mut().zip(src.as_chunks::<2>().0) {
            *d = bgr565_to_rgb565(u16::from_le_bytes(*s));
        }
    }
}

#[inline]
fn blit_rgb565_to_rgb565_native(dst: &mut [u16], src: &[u8]) {
    #[cfg(target_endian = "little")]
    {
        // SAFETY: `dst` holds `dst.len()` writable little-endian `u16` values
        // (`dst.len() * 2` bytes), matching `src`.
        let dst_bytes = unsafe {
            core::slice::from_raw_parts_mut(dst.as_mut_ptr().cast::<u8>(), dst.len() * 2)
        };
        dst_bytes.copy_from_slice(&src[..dst.len() * 2]);
    }
    #[cfg(not(target_endian = "little"))]
    {
        for (d, s) in dst.iter_mut().zip(src.as_chunks::<2>().0) {
            *d = u16::from_le_bytes(*s);
        }
    }
}

#[inline]
pub(crate) fn blit_psm5650_to_rgba_span<const ARGB: bool>(dst: &mut [u8], src: &[u8]) {
    #[cfg(pocket_simd_blend)]
    let (dst, src) = span::expand_565(dst, src, ARGB);
    if let Some(dst32) = aligned_words_mut::<u32>(dst) {
        for (d, s) in dst32.iter_mut().zip(src.as_chunks::<2>().0) {
            let px16 = u16::from_le_bytes(*s) as u32;
            let r5 = px16 & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = (px16 >> 11) & 0x1f;
            let r = (r5 << 3) | (r5 >> 2);
            let g = (g6 << 2) | (g6 >> 4);
            let b = (b5 << 3) | (b5 >> 2);
            *d = pixel_le_word::<ARGB>(r, g, b);
        }
    } else {
        for (d, s) in dst
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(src.as_chunks::<2>().0)
        {
            let px16 = u16::from_le_bytes(*s) as u32;
            let r5 = px16 & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = (px16 >> 11) & 0x1f;
            let r = (r5 << 3) | (r5 >> 2);
            let g = (g6 << 2) | (g6 >> 4);
            let b = (b5 << 3) | (b5 >> 2);
            *d = pixel_bytes::<ARGB>(r, g, b);
        }
    }
}

#[inline]
pub(crate) fn blit_rgb565_to_rgba_span<const ARGB: bool>(dst: &mut [u8], src: &[u8]) {
    #[cfg(pocket_simd_blend)]
    let (dst, src) = span::expand_565(dst, src, !ARGB);
    if let Some(dst32) = aligned_words_mut::<u32>(dst) {
        for (d, s) in dst32.iter_mut().zip(src.as_chunks::<2>().0) {
            let px16 = u16::from_le_bytes(*s) as u32;
            let r5 = (px16 >> 11) & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = px16 & 0x1f;
            let r = (r5 << 3) | (r5 >> 2);
            let g = (g6 << 2) | (g6 >> 4);
            let b = (b5 << 3) | (b5 >> 2);
            *d = pixel_le_word::<ARGB>(r, g, b);
        }
    } else {
        for (d, s) in dst
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(src.as_chunks::<2>().0)
        {
            let px16 = u16::from_le_bytes(*s) as u32;
            let r5 = (px16 >> 11) & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = px16 & 0x1f;
            let r = (r5 << 3) | (r5 >> 2);
            let g = (g6 << 2) | (g6 >> 4);
            let b = (b5 << 3) | (b5 >> 2);
            *d = pixel_bytes::<ARGB>(r, g, b);
        }
    }
}

#[inline]
pub(crate) fn blit_psm8888_to_rgba_span<const ARGB: bool>(dst: &mut [u8], src: &[u8]) {
    #[cfg(pocket_simd_blend)]
    let (dst, src) = {
        let bytes = span::blend_prefix::<ARGB>(dst, src.as_chunks::<4>().0) * 4;
        (&mut dst[bytes..], &src[bytes..])
    };
    let src_px = src.as_chunks::<4>().0;
    let len = src_px.len();
    if !ARGB {
        let mut i = 0usize;
        while i < len {
            let a = src_px[i][3];
            if a == 0 {
                i += 1;
                continue;
            }
            if a == 255 {
                let run_start = i;
                i += 1;
                while i < len && src_px[i][3] == 255 {
                    i += 1;
                }
                dst[run_start * 4..i * 4].copy_from_slice(&src[run_start * 4..i * 4]);
                continue;
            }
            let p = src_px[i];
            let chunk: &mut [u8; 4] = (&mut dst[i * 4..i * 4 + 4]).try_into().unwrap();
            blend_rgba_pixel::<false>(chunk, p[0] as u32, p[1] as u32, p[2] as u32, a as u32);
            i += 1;
        }
        return;
    }
    if let Some(dst32) = aligned_words_mut::<u32>(dst) {
        for (d, p) in dst32.iter_mut().zip(src_px) {
            let a = p[3] as u32;
            if a == 0 {
                continue;
            }
            if a >= 255 {
                *d = pixel_le_word::<true>(p[0] as u32, p[1] as u32, p[2] as u32);
            } else {
                *d = swar_blend_rgba_le::<true>(*d, p[0] as u32, p[1] as u32, p[2] as u32, a);
            }
        }
    } else {
        for (d, p) in dst.as_chunks_mut::<4>().0.iter_mut().zip(src_px) {
            blend_rgba_pixel::<true>(d, p[0] as u32, p[1] as u32, p[2] as u32, p[3] as u32);
        }
    }
}

#[inline]
fn blit_psm8888_to_rgb565_native(dst: &mut [u16], src: &[u8]) {
    if cfg!(target_endian = "little") {
        if let Some(texels) = aligned_words::<u32>(src) {
            return rgb565::blit_rgba8888(dst, texels);
        }
    }
    #[cfg(pocket_simd_blend)]
    let (dst, src) = {
        let done = span::blend_565(dst, src.as_chunks::<4>().0);
        (&mut dst[done..], &src[4 * done..])
    };
    for (d, p) in dst.iter_mut().zip(src.as_chunks::<4>().0) {
        let a = p[3] as u32;
        if a == 0 {
            continue;
        }
        if a >= 255 {
            *d = pack_rgb565(p[0] as u32, p[1] as u32, p[2] as u32);
        } else {
            blend_rgb565_pixel(d, p[0] as u32, p[1] as u32, p[2] as u32, a);
        }
    }
}

#[inline]
pub(crate) fn blit_psm8888_to_rgb565_words(words_le: &mut [u16], src: &[u8]) {
    if cfg!(target_endian = "little") {
        return blit_psm8888_to_rgb565_native(words_le, src);
    }
    for (d, p) in words_le.iter_mut().zip(src.as_chunks::<4>().0) {
        let a = p[3] as u32;
        if a == 0 {
            continue;
        }
        if a >= 255 {
            *d = pack_rgb565(p[0] as u32, p[1] as u32, p[2] as u32).to_le();
        } else {
            let mut v = u16::from_le(*d);
            blend_rgb565_pixel(&mut v, p[0] as u32, p[1] as u32, p[2] as u32, a);
            *d = v.to_le();
        }
    }
}

#[inline]
pub(crate) fn blit_psm8888_to_rgb565_bytes(dst: &mut [u8], src: &[u8]) {
    #[cfg(pocket_simd_blend)]
    let (dst, src) = {
        let done = span::blend_565_bytes(dst, src.as_chunks::<4>().0);
        (&mut dst[2 * done..], &src[4 * done..])
    };
    for (d, p) in dst.as_chunks_mut::<2>().0.iter_mut().zip(src.as_chunks::<4>().0) {
        let a = p[3] as u32;
        if a == 0 {
            continue;
        }
        if a >= 255 {
            *d = pack_rgb565(p[0] as u32, p[1] as u32, p[2] as u32).to_le_bytes();
        } else {
            let mut v = u16::from_le_bytes(*d);
            blend_rgb565_pixel(&mut v, p[0] as u32, p[1] as u32, p[2] as u32, a);
            *d = v.to_le_bytes();
        }
    }
}

// ---- pixel targets --------------------------------------------------------------

/// State a renderer keeps across operations and strips.
pub(crate) struct Shading {
    pub coverage: rgb565::CoverageBlender,
    /// Axes asked for before: the corners, edges and images of a frame repeat
    /// few sizes, once per strip.
    unit_axes: [Option<(Axis, Option<i32>)>; 8],
}

impl Shading {
    pub const fn new() -> Self {
        Self {
            coverage: rgb565::CoverageBlender::new(),
            unit_axes: [None; 8],
        }
    }
}

/// Framebuffer target. Only `pixel_len`, `blend`, and `fill_opaque` are
/// required (so `reference.rs` remains a pure per-pixel oracle); production
/// targets override the vectorized span and blit methods.
pub(crate) trait RenderTarget {
    /// What the renderer lends its target, if a renderer owns the target.
    #[inline(always)]
    fn shading(&mut self) -> Option<&mut Shading> {
        None
    }

    /// Whether [`fast`](Self::fast) can hold: targets where it cannot build
    /// none of the kernels.
    const FAST: bool = false;

    /// Whether to draw with the [`fast`] kernels. Every span of such a target
    /// is an [`rgb565_span`](Self::rgb565_span).
    #[inline(always)]
    fn fast(&self) -> bool {
        false
    }

    /// Gray surfaces accept luminance rows and straight (Y, A) samples.
    fn is_gray(&self) -> bool {
        false
    }
    fn draw_gray(&mut self, _start: usize, _row: gray_texture::Row<'_>) {
        unreachable!()
    }
    /// Let the owner of a gray target draw `rows` from pixel `start`, in rows
    /// `stride` pixels apart, as [`draw_gray`](Self::draw_gray) draws them
    /// row by row. `false` when nothing is drawn.
    fn blit_gray(&mut self, _start: usize, _stride: usize, _rows: gray_texture::Rows<'_>) -> bool {
        false
    }

    fn pixel_len(&self) -> usize;
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32);
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32);

    /// An aligned span of little-endian RGB565 destination words, if available.
    #[inline]
    fn rgb565_span(&mut self, _start: usize, _len: usize) -> Option<&mut [u16]> {
        None
    }

    #[inline]
    fn clear_span(&mut self, start: usize, len: usize) {
        if len > 0 {
            self.fill_opaque(start, len, 0, 0, 0);
        }
    }

    #[inline]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        for offset in start..start + len {
            self.blend(offset, r, g, b, a);
        }
    }

    #[inline]
    fn fill_rect_translucent(
        &mut self,
        stride: i32,
        c: Clip,
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        let row_pixels = (c.x1 - c.x0) as usize;
        for y in c.y0..c.y1 {
            self.blend_fill((y * stride + c.x0) as usize, row_pixels, r, g, b, a);
        }
    }

    #[inline]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        for (index, &color) in colors.iter().enumerate() {
            let (r, g, b, a) = channels(color);
            self.blend(start + index, r, g, b, a);
        }
    }

    #[cfg(pocket_simd_blend)]
    #[inline(always)]
    fn blend_gouraud_magic(
        &mut self,
        _start: usize,
        _len: usize,
        _num: &mut [u32; 4],
        _step: &[u32; 4],
        _magic: u32,
        _shift: u32,
        _const_alpha: u32,
    ) -> usize {
        0
    }

    #[inline]
    fn blend_coverage(
        &mut self,
        start: usize,
        coverages: &[u8],
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        if a == 0 {
            return;
        }
        for (index, &cov) in coverages.iter().enumerate() {
            if cov != 0 {
                let eff_a = if a >= 255 {
                    cov as u32
                } else {
                    div255(a * cov as u32)
                };
                if eff_a != 0 {
                    self.blend(start + index, r, g, b, eff_a);
                }
            }
        }
    }

    /// [`blend_coverage`](Self::blend_coverage) for the glyphs of a text. A
    /// target that records what kind of content set a pixel tells the two
    /// apart.
    #[inline]
    fn blend_text(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        self.blend_coverage(start, coverages, r, g, b, a);
    }

    #[inline]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        for (i, s) in src_bytes[..count * 2].as_chunks::<2>().0.iter().enumerate() {
            let px16 = u16::from_le_bytes(*s) as u32;
            let r5 = px16 & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = (px16 >> 11) & 0x1f;
            self.blend(
                start + i,
                (r5 << 3) | (r5 >> 2),
                (g6 << 2) | (g6 >> 4),
                (b5 << 3) | (b5 >> 2),
                255,
            );
        }
    }

    #[inline]
    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        for (i, s) in src_bytes[..count * 2].as_chunks::<2>().0.iter().enumerate() {
            let px16 = u16::from_le_bytes(*s) as u32;
            let r5 = (px16 >> 11) & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = px16 & 0x1f;
            self.blend(
                start + i,
                (r5 << 3) | (r5 >> 2),
                (g6 << 2) | (g6 >> 4),
                (b5 << 3) | (b5 >> 2),
                255,
            );
        }
    }

    #[inline]
    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        for (i, p) in src_bytes[..count * 4].as_chunks::<4>().0.iter().enumerate() {
            self.blend(start + i, p[0] as u32, p[1] as u32, p[2] as u32, p[3] as u32);
        }
    }

    #[inline]
    fn copy_first_row(&mut self, _stride: i32, _c: Clip) -> bool {
        false
    }

    #[inline]
    fn clear_black(&mut self) {
        let len = self.pixel_len();
        self.clear_span(0, len);
    }

    /// Validated native-endian RGB565 base pointer `(row0_at_min_x, row_stride_u16)`
    /// for a clipped rectangle `[min_x..max_x) x [min_y..max_y)`. Validated once
    /// per triangle so scanline loops advance a row pointer with one addition and
    /// fuse texel decode + RGB565 write without an intermediate RGBA8888 buffer.
    #[inline(always)]
    fn rgb565_rect_ptr(
        &mut self,
        _min_x: i32,
        _max_x: i32,
        _min_y: i32,
        _max_y: i32,
        _stride: i32,
    ) -> Option<(*mut u16, usize)> {
        None
    }
}

pub(crate) struct RgbaTarget<'a, const ARGB: bool> {
    pub bytes: &'a mut [u8],
}

impl<const ARGB: bool> RenderTarget for RgbaTarget<'_, ARGB> {
    #[inline]
    fn pixel_len(&self) -> usize {
        assert_eq!(
            self.bytes.len() & 3,
            0,
            "scaled framebuffer byte length must be a multiple of four"
        );
        self.bytes.len() / 4
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        let o = offset * 4;
        let pixel: &mut [u8; 4] = (&mut self.bytes[o..o + 4]).try_into().unwrap();
        blend_rgba_pixel::<ARGB>(pixel, r, g, b, a);
    }

    #[inline]
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        let byte_start = start * 4;
        fill_opaque_span::<ARGB>(&mut self.bytes[byte_start..byte_start + len * 4], r, g, b);
    }

    #[inline]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        blend_rgba_fill_span::<ARGB>(&mut self.bytes[start * 4..(start + len) * 4], r, g, b, a);
    }

    #[inline]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        blend_rgba_span_colors::<ARGB>(
            &mut self.bytes[start * 4..(start + colors.len()) * 4],
            colors,
        );
    }

    #[cfg(pocket_simd_blend)]
    #[inline]
    fn blend_gouraud_magic(
        &mut self,
        start: usize,
        len: usize,
        num: &mut [u32; 4],
        step: &[u32; 4],
        magic: u32,
        shift: u32,
        const_alpha: u32,
    ) -> usize {
        span::gouraud_blend::<ARGB>(
            &mut self.bytes[start * 4..(start + len) * 4],
            num,
            step,
            magic,
            shift,
            const_alpha,
        )
    }

    #[inline]
    fn blend_coverage(
        &mut self,
        start: usize,
        coverages: &[u8],
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        blend_coverage_rgba_span::<ARGB>(
            &mut self.bytes[start * 4..(start + coverages.len()) * 4],
            coverages,
            r,
            g,
            b,
            a,
        );
    }

    #[inline]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        blit_psm5650_to_rgba_span::<ARGB>(
            &mut self.bytes[start * 4..(start + count) * 4],
            &src_bytes[..count * 2],
        );
    }

    #[inline]
    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        blit_rgb565_to_rgba_span::<ARGB>(
            &mut self.bytes[start * 4..(start + count) * 4],
            &src_bytes[..count * 2],
        );
    }

    #[inline]
    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        blit_psm8888_to_rgba_span::<ARGB>(
            &mut self.bytes[start * 4..(start + count) * 4],
            &src_bytes[..count * 4],
        );
    }

    #[inline]
    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let len = (c.x1 - c.x0) as usize;
        if len == 0 || c.y1 - c.y0 <= 1 {
            return true;
        }
        let row_bytes = len * 4;
        let src0 = (c.y0 * stride + c.x0) as usize * 4;
        for py in (c.y0 + 1)..c.y1 {
            let dst0 = (py * stride + c.x0) as usize * 4;
            self.bytes.copy_within(src0..src0 + row_bytes, dst0);
        }
        true
    }
}

/// RGBA8 target that keeps coverage (premultiplied RGB + accumulated alpha).
pub(crate) struct PremultipliedTarget<'a> {
    pub bytes: &'a mut [u8],
}

#[inline(always)]
fn blend_premultiplied_pixel(pixel: &mut [u8; 4], r: u32, g: u32, b: u32, a: u32) {
    if a >= 255 {
        *pixel = [r as u8, g as u8, b as u8, 255];
        return;
    }
    if a == 0 {
        return;
    }
    let ia = 255 - a;
    pixel[0] = div255(r * a + pixel[0] as u32 * ia) as u8;
    pixel[1] = div255(g * a + pixel[1] as u32 * ia) as u8;
    pixel[2] = div255(b * a + pixel[2] as u32 * ia) as u8;
    pixel[3] = div255(255 * a + pixel[3] as u32 * ia) as u8;
}

impl RenderTarget for PremultipliedTarget<'_> {
    #[inline]
    fn pixel_len(&self) -> usize {
        assert_eq!(
            self.bytes.len() & 3,
            0,
            "scaled framebuffer byte length must be a multiple of four"
        );
        self.bytes.len() / 4
    }

    #[inline]
    fn clear_span(&mut self, start: usize, len: usize) {
        self.bytes[start * 4..(start + len) * 4].fill(0);
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        let o = offset * 4;
        let pixel: &mut [u8; 4] = (&mut self.bytes[o..o + 4]).try_into().unwrap();
        blend_premultiplied_pixel(pixel, r, g, b, a);
    }

    #[inline]
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        let byte_start = start * 4;
        fill_opaque_span::<false>(&mut self.bytes[byte_start..byte_start + len * 4], r, g, b);
    }

    #[inline]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        if len == 0 || a == 0 {
            return;
        }
        if a >= 255 {
            self.fill_opaque(start, len, r, g, b);
            return;
        }
        let span = &mut self.bytes[start * 4..(start + len) * 4];
        if let Some(words) = aligned_words_mut::<u32>(span) {
            let ia = 255 - a;
            let sa_rb = (r | (b << 16)) * a + 0x0080_0080;
            let sa_ga = (g | (255 << 16)) * a + 0x0080_0080;
            for w in words {
                let d = u32::from_le(*w);
                let t_rb = sa_rb + (d & 0x00ff_00ff) * ia;
                let out_rb = ((t_rb + ((t_rb >> 8) & 0x00ff_00ff)) >> 8) & 0x00ff_00ff;
                let t_ga = sa_ga + ((d >> 8) & 0x00ff_00ff) * ia;
                let out_ga = (t_ga + ((t_ga >> 8) & 0x00ff_00ff)) & 0xff00_ff00;
                *w = (out_rb | out_ga).to_le();
            }
        } else {
            for pixel in span.as_chunks_mut::<4>().0.iter_mut() {
                blend_premultiplied_pixel(pixel, r, g, b, a);
            }
        }
    }

    #[inline]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        let span = &mut self.bytes[start * 4..(start + colors.len()) * 4];
        if let Some(words) = aligned_words_mut::<u32>(span) {
            for (w, &color) in words.iter_mut().zip(colors) {
                let a = color >> 24;
                if a == 0 {
                    continue;
                }
                if a >= 255 {
                    *w = (color | 0xff00_0000).to_le();
                    continue;
                }
                let (r, g, b, _) = channels(color);
                let d = u32::from_le(*w);
                let ia = 255 - a;
                let t_rb = (r | (b << 16)) * a + (d & 0x00ff_00ff) * ia + 0x0080_0080;
                let out_rb = ((t_rb + ((t_rb >> 8) & 0x00ff_00ff)) >> 8) & 0x00ff_00ff;
                let t_ga = (g | (255 << 16)) * a + ((d >> 8) & 0x00ff_00ff) * ia + 0x0080_0080;
                let out_ga = (t_ga + ((t_ga >> 8) & 0x00ff_00ff)) & 0xff00_ff00;
                *w = (out_rb | out_ga).to_le();
            }
        } else {
            for (pixel, &color) in span.as_chunks_mut::<4>().0.iter_mut().zip(colors) {
                let (r, g, b, a) = channels(color);
                blend_premultiplied_pixel(pixel, r, g, b, a);
            }
        }
    }

    #[inline]
    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let len = (c.x1 - c.x0) as usize;
        if len == 0 || c.y1 - c.y0 <= 1 {
            return true;
        }
        let row_bytes = len * 4;
        let src0 = (c.y0 * stride + c.x0) as usize * 4;
        for py in (c.y0 + 1)..c.y1 {
            let dst0 = (py * stride + c.x0) as usize * 4;
            self.bytes.copy_within(src0..src0 + row_bytes, dst0);
        }
        true
    }

    #[inline]
    fn clear_black(&mut self) {
        self.bytes.fill(0);
    }
}

pub(crate) struct Rgb565Target<'a> {
    pub pixels: &'a mut [u16],
}

struct Rgb565WindowTarget<'a> {
    pixels: &'a mut [u16],
    full_stride: usize,
    full_pixel_len: usize,
    origin_x: usize,
    origin_y: usize,
    width: usize,
    height: usize,
}

#[inline(always)]
pub const fn pack_rgb565(r: u32, g: u32, b: u32) -> u16 {
    (((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3)) as u16
}

#[inline(always)]
pub(crate) const fn pack_rgb565_abgr(color: u32) -> u16 {
    (((color << 8) & 0xf800) | ((color >> 5) & 0x07e0) | ((color >> 19) & 0x001f)) as u16
}

#[inline(always)]
fn unpack_rgb565(pixel: u16) -> (u32, u32, u32) {
    let r5 = (pixel as u32 >> 11) & 0x1f;
    let g6 = (pixel as u32 >> 5) & 0x3f;
    let b5 = pixel as u32 & 0x1f;
    (
        (r5 << 3) | (r5 >> 2),
        (g6 << 2) | (g6 >> 4),
        (b5 << 3) | (b5 >> 2),
    )
}

/// Branchless straight-alpha RGB over RGB565 arithmetic: algebraically exact for
/// all `0 <= a <= 255` (including `a == 0` -> `dst` and `a == 255` -> `pack_rgb565`).
#[inline(always)]
fn blend_rgb565_branchless(dst: u16, r: u32, g: u32, b: u32, a: u32) -> u16 {
    let (dr, dg, db) = unpack_rgb565(dst);
    let ia = 255 - a;
    pack_rgb565(
        div255(r * a + dr * ia),
        div255(g * a + dg * ia),
        div255(b * a + db * ia),
    )
}

/// Blend straight-alpha RGB over one RGB565 pixel with the rasterizer's arithmetic.
#[inline(always)]
pub fn blend_rgb565_pixel(pixel: &mut u16, r: u32, g: u32, b: u32, a: u32) {
    if a >= 255 {
        *pixel = pack_rgb565(r, g, b);
        return;
    }
    if a == 0 {
        return;
    }
    *pixel = blend_rgb565_branchless(*pixel, r, g, b, a);
}

#[inline]
pub(crate) fn blend_rgb565_span_native(pixels: &mut [u16], colors: &[u32]) {
    rgb565::blit_rgba8888(pixels, colors);
}

#[inline]
pub(crate) fn blend_rgb565_span_words_le(words_le: &mut [u16], colors: &[u32]) {
    if cfg!(target_endian = "little") {
        return rgb565::blit_rgba8888(words_le, colors);
    }
    let mut or_c = 0u32;
    let mut and_c = u32::MAX;
    for &c in colors {
        or_c |= c;
        and_c &= c;
    }
    if (or_c >> 24) == 0 {
        return;
    }
    if (and_c >> 24) == 255 {
        for (word, &color) in words_le.iter_mut().zip(colors) {
            *word = pack_rgb565_abgr(color).to_le();
        }
        return;
    }
    for (word, &color) in words_le.iter_mut().zip(colors) {
        let a = color >> 24;
        if a == 0 {
            continue;
        }
        if a >= 255 {
            *word = pack_rgb565_abgr(color).to_le();
        } else {
            let (r, g, b, _) = channels(color);
            *word = blend_rgb565_branchless(u16::from_le(*word), r, g, b, a).to_le();
        }
    }
}

impl RenderTarget for Rgb565Target<'_> {
    const FAST: bool = cfg!(all(feature = "fast", target_endian = "little"));

    #[inline]
    fn pixel_len(&self) -> usize {
        self.pixels.len()
    }

    #[cfg(target_endian = "little")]
    #[inline]
    fn rgb565_span(&mut self, start: usize, len: usize) -> Option<&mut [u16]> {
        Some(&mut self.pixels[start..start + len])
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        blend_rgb565_pixel(&mut self.pixels[offset], r, g, b, a);
    }

    #[inline]
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        rgb565::fill(&mut self.pixels[start..start + len], pack_rgb565(r, g, b));
    }

    #[inline]
    fn clear_span(&mut self, start: usize, len: usize) {
        rgb565::fill(&mut self.pixels[start..start + len], 0);
    }

    fn fill_rect_translucent(
        &mut self,
        stride: i32,
        c: Clip,
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        if c.x0 >= c.x1 || c.y0 >= c.y1 || a == 0 {
            return;
        }
        let Some((at, row_pixels)) = self.rgb565_rect_ptr(c.x0, c.x1, c.y0, c.y1, stride) else {
            panic!("raster fill escaped the RGB565 framebuffer");
        };
        // SAFETY: `rgb565_rect_ptr` validated the rectangle.
        unsafe {
            FillBlender::new([r, g, b, a]).rect(
                at,
                row_pixels,
                (c.x1 - c.x0) as usize,
                (c.y1 - c.y0) as usize,
            );
        }
    }

    #[inline]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        if len == 0 || a == 0 {
            return;
        }
        if a >= 255 {
            self.fill_opaque(start, len, r, g, b);
            return;
        }
        let span = &mut self.pixels[start..start + len];
        // SAFETY: the rectangle is the one row of `span`.
        unsafe {
            FillBlender::new([r, g, b, a]).rect(span.as_mut_ptr(), len, len, 1);
        }
    }

    #[inline]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        blend_rgb565_span_native(&mut self.pixels[start..start + colors.len()], colors);
    }

    #[inline]
    fn blend_coverage(
        &mut self,
        start: usize,
        coverages: &[u8],
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        if coverages.is_empty() || a == 0 {
            return;
        }
        blend_coverage_rgb565_native(
            &mut self.pixels[start..start + coverages.len()],
            coverages,
            r,
            g,
            b,
            a,
        );
    }

    #[inline]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        blit_psm5650_to_rgb565_native(
            &mut self.pixels[start..start + count],
            &src_bytes[..count * 2],
        );
    }

    #[inline]
    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        blit_rgb565_to_rgb565_native(
            &mut self.pixels[start..start + count],
            &src_bytes[..count * 2],
        );
    }

    #[inline]
    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        blit_psm8888_to_rgb565_native(
            &mut self.pixels[start..start + count],
            &src_bytes[..count * 4],
        );
    }

    #[inline]
    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let len = (c.x1 - c.x0) as usize;
        if len == 0 || c.y1 - c.y0 <= 1 {
            return true;
        }
        let src0 = (c.y0 * stride + c.x0) as usize;
        for py in (c.y0 + 1)..c.y1 {
            let dst0 = (py * stride + c.x0) as usize;
            self.pixels.copy_within(src0..src0 + len, dst0);
        }
        true
    }

    #[inline(always)]
    fn rgb565_rect_ptr(
        &mut self,
        min_x: i32,
        max_x: i32,
        min_y: i32,
        max_y: i32,
        stride: i32,
    ) -> Option<(*mut u16, usize)> {
        if min_x < 0
            || min_y < 0
            || stride <= 0
            || min_x >= max_x
            || min_y >= max_y
            || max_x > stride
        {
            return None;
        }
        let s = stride as usize;
        let start = (min_y as usize).checked_mul(s)?.checked_add(min_x as usize)?;
        let last_end = ((max_y - 1) as usize)
            .checked_mul(s)?
            .checked_add(max_x as usize)?;
        if last_end > self.pixels.len() {
            return None;
        }
        Some((unsafe { self.pixels.as_mut_ptr().add(start) }, s))
    }
}

impl Rgb565WindowTarget<'_> {
    #[inline]
    fn local_offset(&self, full_offset: usize) -> usize {
        let y = full_offset / self.full_stride;
        let x = full_offset % self.full_stride;
        assert!(
            x >= self.origin_x
                && x < self.origin_x + self.width
                && y >= self.origin_y
                && y < self.origin_y + self.height,
            "raster write escaped the compact RGB565 window"
        );
        (y - self.origin_y) * self.width + (x - self.origin_x)
    }

    #[inline]
    fn span_offset(&self, start: usize, len: usize) -> usize {
        let full_x = start % self.full_stride;
        let local = self.local_offset(start);
        assert!(
            len <= self.origin_x + self.width - full_x,
            "raster span crossed a compact RGB565 window row"
        );
        local
    }
}

impl RenderTarget for Rgb565WindowTarget<'_> {
    #[inline]
    fn pixel_len(&self) -> usize {
        self.full_pixel_len
    }

    #[cfg(target_endian = "little")]
    #[inline]
    fn rgb565_span(&mut self, start: usize, len: usize) -> Option<&mut [u16]> {
        if len == 0 {
            return Some(&mut []);
        }
        let local = self.span_offset(start, len);
        Some(&mut self.pixels[local..local + len])
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        let offset = self.local_offset(offset);
        blend_rgb565_pixel(&mut self.pixels[offset], r, g, b, a);
    }

    #[inline]
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        if len == 0 {
            return;
        }
        let local = self.span_offset(start, len);
        self.pixels[local..local + len].fill(pack_rgb565(r, g, b));
    }

    #[cfg(pocket_simd_blend)]
    fn fill_rect_translucent(&mut self, stride: i32, c: Clip, r: u32, g: u32, b: u32, a: u32) {
        // Translate the clipped rectangle once. The window is tightly packed.
        let local = Clip {
            x0: c.x0 - self.origin_x as i32,
            x1: c.x1 - self.origin_x as i32,
            y0: c.y0 - self.origin_y as i32,
            y1: c.y1 - self.origin_y as i32,
        };
        assert_eq!(stride as usize, self.full_stride);
        assert!(local.x0 >= 0 && local.x1 <= self.width as i32);
        assert!(local.y0 >= 0 && local.y1 <= self.height as i32);
        Rgb565Target { pixels: self.pixels }
            .fill_rect_translucent(self.width as i32, local, r, g, b, a);
    }

    #[cfg(not(pocket_simd_blend))]
    fn fill_rect_translucent(
        &mut self,
        stride: i32,
        c: Clip,
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        let row_pixels = (c.x1 - c.x0) as usize;
        let rows = (c.y1 - c.y0) as usize;
        if row_pixels == 0 || rows == 0 || a == 0 {
            return;
        }
        if use_rgb565_lut(row_pixels, rows) {
            let lut = Rgb565BlendLut::new(r, g, b, a);
            for y in c.y0..c.y1 {
                let local = self.span_offset((y * stride + c.x0) as usize, row_pixels);
                blend_rgb565_lut_native(&mut self.pixels[local..local + row_pixels], &lut);
            }
            return;
        }
        for y in c.y0..c.y1 {
            let local = self.span_offset((y * stride + c.x0) as usize, row_pixels);
            blend_rgb565_fill_native(&mut self.pixels[local..local + row_pixels], r, g, b, a);
        }
    }

    #[inline]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        if len == 0 || a == 0 {
            return;
        }
        if a >= 255 {
            self.fill_opaque(start, len, r, g, b);
            return;
        }
        let local = self.span_offset(start, len);
        if use_rgb565_lut(len, 1) {
            let lut = Rgb565BlendLut::new(r, g, b, a);
            blend_rgb565_lut_native(&mut self.pixels[local..local + len], &lut);
        } else {
            blend_rgb565_fill_native(&mut self.pixels[local..local + len], r, g, b, a);
        }
    }

    #[inline]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        if colors.is_empty() {
            return;
        }
        let local = self.span_offset(start, colors.len());
        blend_rgb565_span_native(&mut self.pixels[local..local + colors.len()], colors);
    }

    #[inline]
    fn blend_coverage(
        &mut self,
        start: usize,
        coverages: &[u8],
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        if coverages.is_empty() || a == 0 {
            return;
        }
        let local = self.span_offset(start, coverages.len());
        blend_coverage_rgb565_native(
            &mut self.pixels[local..local + coverages.len()],
            coverages,
            r,
            g,
            b,
            a,
        );
    }

    #[inline]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        let local = self.span_offset(start, count);
        blit_psm5650_to_rgb565_native(
            &mut self.pixels[local..local + count],
            &src_bytes[..count * 2],
        );
    }

    #[inline]
    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        let local = self.span_offset(start, count);
        blit_rgb565_to_rgb565_native(
            &mut self.pixels[local..local + count],
            &src_bytes[..count * 2],
        );
    }

    #[inline]
    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        let local = self.span_offset(start, count);
        blit_psm8888_to_rgb565_native(
            &mut self.pixels[local..local + count],
            &src_bytes[..count * 4],
        );
    }

    #[inline]
    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let len = (c.x1 - c.x0) as usize;
        if len == 0 || c.y1 - c.y0 <= 1 {
            return true;
        }
        let src0 = self.span_offset((c.y0 * stride + c.x0) as usize, len);
        for py in (c.y0 + 1)..c.y1 {
            let dst0 = self.span_offset((py * stride + c.x0) as usize, len);
            self.pixels.copy_within(src0..src0 + len, dst0);
        }
        true
    }

    #[inline(always)]
    fn rgb565_rect_ptr(
        &mut self,
        min_x: i32,
        max_x: i32,
        min_y: i32,
        max_y: i32,
        _stride: i32,
    ) -> Option<(*mut u16, usize)> {
        if min_x < 0 || min_y < 0 || min_x >= max_x || min_y >= max_y {
            return None;
        }
        let (x0, x1, y0, y1) = (min_x as usize, max_x as usize, min_y as usize, max_y as usize);
        if x0 < self.origin_x
            || x1 - self.origin_x > self.width
            || y0 < self.origin_y
            || y1 - self.origin_y > self.height
        {
            return None;
        }
        let start = (y0 - self.origin_y)
            .checked_mul(self.width)?
            .checked_add(x0 - self.origin_x)?;
        let last_end = (y1 - 1 - self.origin_y)
            .checked_mul(self.width)?
            .checked_add(x1 - self.origin_x)?;
        if last_end > self.pixels.len() {
            return None;
        }
        Some((unsafe { self.pixels.as_mut_ptr().add(start) }, self.width))
    }
}

/// Fill an already-clipped span rect with one flat color.
fn fill_rect<T: RenderTarget>(target: &mut T, stride: i32, c: Clip, color: u32) {
    let (r, g, b, a) = channels(color);
    if a == 0 {
        return;
    }
    if a >= 255 {
        let row_pixels = (c.x1 - c.x0) as usize;
        if let Some((at, row_stride)) = target.rgb565_rect_ptr(c.x0, c.x1, c.y0, c.y1, stride) {
            // SAFETY: `rgb565_rect_ptr` validated the rectangle.
            unsafe {
                rgb565::fill_rect(
                    at,
                    row_stride,
                    row_pixels,
                    (c.y1 - c.y0) as usize,
                    pack_rgb565(r, g, b),
                );
            }
            return;
        }
        for y in c.y0..c.y1 {
            let start = (y * stride + c.x0) as usize;
            target.fill_opaque(start, row_pixels, r, g, b);
        }
        return;
    }
    target.fill_rect_translucent(stride, c, r, g, b, a);
}

/// Blends one translucent color over the spans of a shape, which mostly share
/// a background.
enum SpanBlender {
    Exact(FillBlender<ExactPair>),
    Fast(FillBlender<fast::Pair>),
}

impl SpanBlender {
    #[inline]
    fn new(color: [u32; 4], fast: bool) -> Self {
        if fast {
            Self::Fast(FillBlender::with(fast::Pair::flat(color)))
        } else {
            Self::Exact(FillBlender::new(color))
        }
    }

    /// Blend a span; false when `target` has no RGB565 span.
    #[inline(always)]
    fn blend<T: RenderTarget>(&mut self, target: &mut T, start: usize, len: usize) -> bool {
        let Some(pixels) = target.rgb565_span(start, len) else {
            return false;
        };
        let at = pixels.as_mut_ptr();
        // SAFETY: the rectangle is the one row of `pixels`.
        unsafe {
            match self {
                Self::Exact(blender) => blender.rect(at, len, len, 1),
                Self::Fast(blender) => blender.rect(at, len, len, 1),
            }
        }
        true
    }
}

/// Where the coverage of one color goes: the RGB565 kernel over a validated
/// rectangle, or the target's own rows.
struct CoverageSink<'t, T> {
    target: &'t mut T,
    stride: i32,
    clip: Clip,
    color: [u32; 4],
    direct: Option<(*mut u16, usize)>,
    /// The coverage is that of glyphs.
    text: bool,
    /// Used when the target has no [`Shading`].
    blender: Option<rgb565::CoverageBlender>,
}

impl<'t, T: RenderTarget> CoverageSink<'t, T> {
    /// Every rectangle passed to [`rect`](Self::rect) lies inside `clip`.
    #[inline]
    fn new(target: &'t mut T, stride: i32, clip: Clip, color: [u32; 4]) -> Self {
        let direct = if cfg!(target_endian = "little") {
            target.rgb565_rect_ptr(clip.x0, clip.x1, clip.y0, clip.y1, stride)
        } else {
            None
        };
        Self {
            target,
            stride,
            clip,
            color,
            direct,
            text: false,
            blender: None,
        }
    }

    /// Blend `height` rows of `width` coverages at `(x, y)`. Row `n` starts
    /// at `coverages[n * coverage_stride]`.
    #[inline]
    fn rect(
        &mut self,
        x: i32,
        y: i32,
        width: usize,
        height: usize,
        coverages: &[u8],
        coverage_stride: usize,
    ) {
        if width == 0 || height == 0 {
            return;
        }
        if let Some((at, row_stride)) = self.direct {
            assert!(
                x >= self.clip.x0
                    && y >= self.clip.y0
                    && width <= (self.clip.x1 - x) as usize
                    && height <= (self.clip.y1 - y) as usize
                    && (height - 1) * coverage_stride + width <= coverages.len()
            );
            let blender = match self.target.shading() {
                Some(shading) => &mut shading.coverage,
                None => self.blender.get_or_insert_with(rgb565::CoverageBlender::new),
            };
            blender.set_color(self.color);
            // SAFETY: the rectangle is inside the validated clip and the
            // coverage rows are inside `coverages`.
            unsafe {
                blender.rect(
                    at.add(
                        (y - self.clip.y0) as usize * row_stride + (x - self.clip.x0) as usize,
                    ),
                    row_stride,
                    coverages.as_ptr(),
                    coverage_stride,
                    width,
                    height,
                );
            }
            return;
        }
        let [r, g, b, a] = self.color;
        for row in 0..height {
            let from = row * coverage_stride;
            let start = ((y + row as i32) * self.stride + x) as usize;
            let coverages = &coverages[from..from + width];
            if self.text {
                self.target.blend_text(start, coverages, r, g, b, a);
            } else {
                self.target.blend_coverage(start, coverages, r, g, b, a);
            }
        }
    }
}

/// Integer lerp of two packed ABGR colors at f in `[0,1]` (round-to-nearest;
/// f itself is a deterministic f32 pixel-center fraction).
#[inline(always)]
pub fn lerp_color(from: u32, to: u32, f: f32) -> u32 {
    let mix = |a: u32, b: u32| {
        let af = a as f32;
        (af + (b as f32 - af) * f + 0.5) as u32
    };
    let (fr, fg, fb_, fa) = channels(from);
    let (tr, tg, tb, ta) = channels(to);
    mix(fr, tr) | (mix(fg, tg) << 8) | (mix(fb_, tb) << 16) | (mix(fa, ta) << 24)
}

// ---- the interpreter --------------------------------------------------------------

pub fn render(ui: &(impl RenderResources + ?Sized), words: &[u32], fb: &mut [u8]) {
    render_scaled(ui, words, fb, 1);
}

pub fn render_scaled(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u8],
    scale: u32,
) {
    let mut target = RgbaTarget::<false> { bytes: fb };
    render_scaled_impl(ui, words, &mut target, scale, true);
}

pub fn render_scaled_argb(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u8],
    scale: u32,
) {
    let mut target = RgbaTarget::<true> { bytes: fb };
    render_scaled_impl(ui, words, &mut target, scale, true);
}

pub fn render_scaled_premultiplied(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u8],
    scale: u32,
) {
    let mut target = PremultipliedTarget { bytes: fb };
    render_scaled_impl(ui, words, &mut target, scale, true);
}

pub fn render_scaled_rgb565(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u16],
    scale: u32,
) {
    let mut target = Rgb565Target { pixels: fb };
    render_scaled_impl(ui, words, &mut target, scale, true);
}

pub fn render_scaled_over(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u8],
    scale: u32,
) {
    let mut target = RgbaTarget::<false> { bytes: fb };
    render_scaled_impl(ui, words, &mut target, scale, false);
}

pub fn render_scaled_rgb565_over(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u16],
    scale: u32,
) {
    let mut target = Rgb565Target { pixels: fb };
    render_scaled_impl(ui, words, &mut target, scale, false);
}

pub fn render_scaled_rgb565_window_over(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u16],
    scale: u32,
    window: DamageRect,
) {
    assert!(
        (1..=MAX_RENDER_SCALE).contains(&scale),
        "render scale must be 1 through 4"
    );
    let scale_i = scale as i32;
    let (viewport_w, viewport_h) = ui.viewport();
    let logical_screen = DamageRect::new(0, 0, viewport_w as i32, viewport_h as i32);
    assert!(
        !window.is_empty() && window.intersect(logical_screen) == window,
        "compact RGB565 window must be non-empty and inside the viewport"
    );

    let full_width = logical_screen.x1 * scale_i;
    let full_height = logical_screen.y1 * scale_i;
    let physical = Clip {
        x0: window.x0 * scale_i,
        y0: window.y0 * scale_i,
        x1: window.x1 * scale_i,
        y1: window.y1 * scale_i,
    };
    let width = (physical.x1 - physical.x0) as usize;
    let height = (physical.y1 - physical.y0) as usize;
    assert_eq!(
        fb.len(),
        width * height,
        "compact RGB565 window has the wrong pixel length"
    );

    let mut target = Rgb565WindowTarget {
        pixels: fb,
        full_stride: full_width as usize,
        full_pixel_len: full_width as usize * full_height as usize,
        origin_x: physical.x0 as usize,
        origin_y: physical.y0 as usize,
        width,
        height,
    };
    render_scaled_clipped(ui, words, &mut target, full_width, scale_i, physical);
}

pub fn render_scaled_regions(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u8],
    scale: u32,
    regions: &[DamageRect],
) {
    let mut target = RgbaTarget::<false> { bytes: fb };
    render_scaled_regions_impl(ui, words, &mut target, scale, regions);
}

pub fn render_scaled_argb_regions(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u8],
    scale: u32,
    regions: &[DamageRect],
) {
    let mut target = RgbaTarget::<true> { bytes: fb };
    render_scaled_regions_impl(ui, words, &mut target, scale, regions);
}

pub fn render_scaled_rgb565_regions(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    fb: &mut [u16],
    scale: u32,
    regions: &[DamageRect],
) {
    let mut target = Rgb565Target { pixels: fb };
    render_scaled_regions_impl(ui, words, &mut target, scale, regions);
}

#[inline]
pub(crate) fn render_rect_batch<T: RenderTarget>(
    words: &[u32],
    at: usize,
    count: usize,
    target: &mut T,
    width: i32,
    scale: i32,
    clip: Clip,
) {
    let end = at.saturating_add(count.saturating_mul(4));
    if end > words.len() {
        return;
    }
    if scale == 1 {
        for chunk in words[at..end].as_chunks::<4>().0 {
            let xy_w = chunk[1];
            let y = (xy_w >> 16) as u16 as i16 as i32;
            if y >= clip.y1 {
                continue;
            }
            let wh_w = chunk[2];
            let h = (wh_w >> 16) as i32;
            let y1 = (y + h).min(clip.y1);
            let y0 = y.max(clip.y0);
            if y0 >= y1 {
                continue;
            }
            let x = xy_w as u16 as i16 as i32;
            if x >= clip.x1 {
                continue;
            }
            let w = (wh_w & 0xffff) as i32;
            let x1 = (x + w).min(clip.x1);
            let x0 = x.max(clip.x0);
            if x0 < x1 {
                fill_rect(target, width, Clip { x0, y0, x1, y1 }, chunk[3]);
            }
        }
        return;
    }
    for chunk in words[at..end].as_chunks::<4>().0 {
        let (x, y) = xy(chunk[1], scale);
        let (w, h) = wh(chunk[2], scale);
        let y0 = y.max(clip.y0);
        let y1 = (y + h).min(clip.y1);
        if y0 >= y1 {
            continue;
        }
        let x0 = x.max(clip.x0);
        let x1 = (x + w).min(clip.x1);
        if x0 < x1 {
            fill_rect(
                target,
                width,
                Clip { x0, y0, x1, y1 },
                chunk[3],
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_lenient_strip_op<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    scene: &SceneIndex,
    palettes: &FramePaletteCache,
    draw: StripDraw,
    target: &mut T,
    stride: i32,
    scale_i: i32,
) {
    let indexed = scene.op(draw.op_index as usize);
    let at = indexed.start();
    let rect_count = indexed.rect_count();
    if rect_count > 1 {
        if draw.has_hole() {
            let (left, right) = draw.left_right_clips();
            render_rect_batch(words, at, rect_count, target, stride, scale_i, left);
            render_rect_batch(words, at, rect_count, target, stride, scale_i, right);
        } else {
            render_rect_batch(
                words,
                at,
                rect_count,
                target,
                stride,
                scale_i,
                draw.full_clip(),
            );
        }
        return;
    }
    let hint = PaletteHint::Cache(palettes);
    if draw.has_hole() {
        let (left, right) = draw.left_right_clips();
        render_record(ui, words, at, target, stride, scale_i, left, hint);
        render_record(ui, words, at, target, stride, scale_i, right, hint);
    } else {
        render_record(
            ui,
            words,
            at,
            target,
            stride,
            scale_i,
            draw.full_clip(),
            hint,
        );
    }
}

fn render_scaled_impl<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    target: &mut T,
    scale: u32,
    clear: bool,
) {
    let (width, height, screen) = target_geometry(ui, target, scale);
    let scale_i = scale as i32;
    if SceneIndex::can_index(width, height, words.len()) {
        let viewport = DamageRect::new(0, 0, width / scale_i, height / scale_i);
        let mut scene = SceneIndex::new();
        scene.prepare_lenient_bands(ui, words, viewport, scale, u64::MAX);
        let palettes = FramePaletteCache::new();
        let _ = run_region::<T, ()>(
            &scene,
            target,
            width,
            clear,
            screen,
            |target, draw| {
                draw_lenient_strip_op(ui, words, &scene, &palettes, draw, target, width, scale_i);
                Ok(())
            },
        );
        return;
    }
    if clear {
        target.clear_black();
    }
    render_scaled_clipped_unindexed(ui, words, target, width, scale_i, screen);
}

fn render_scaled_regions_impl<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    target: &mut T,
    scale: u32,
    regions: &[DamageRect],
) {
    let (width, height, screen) = target_geometry(ui, target, scale);
    render_damage_regions(
        ui,
        words,
        target,
        width,
        height,
        scale as i32,
        screen,
        regions,
    );
}

fn target_geometry<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    target: &T,
    scale: u32,
) -> (i32, i32, Clip) {
    let (width, height) = validate_framebuffer(ui, target.pixel_len(), scale);
    let screen = Clip {
        x0: 0,
        y0: 0,
        x1: width,
        y1: height,
    };
    (width, height, screen)
}

pub fn validate_framebuffer(
    ui: &(impl RenderResources + ?Sized),
    pixel_count: usize,
    scale: u32,
) -> (i32, i32) {
    assert!(
        (1..=MAX_RENDER_SCALE).contains(&scale),
        "render scale must be 1 through 4"
    );
    let scale = scale as i32;
    let (viewport_w, viewport_h) = ui.viewport();
    let width = viewport_w as i32 * scale;
    let height = viewport_h as i32 * scale;
    assert!(
        width > 0 && height > 0,
        "viewport must have positive dimensions"
    );
    let expected = width as usize * height as usize;
    assert_eq!(
        pixel_count, expected,
        "scaled framebuffer has the wrong pixel count"
    );
    (width, height)
}

#[allow(clippy::too_many_arguments)]
fn render_damage_regions<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    target: &mut T,
    width: i32,
    height: i32,
    scale: i32,
    screen: Clip,
    regions: &[DamageRect],
) {
    if regions.is_empty() {
        return;
    }
    let logical_screen = DamageRect::new(0, 0, width / scale, height / scale);
    let physical_clip = |region: DamageRect| -> Option<Clip> {
        let region = region.intersect(logical_screen);
        if region.is_empty() {
            return None;
        }
        let physical = Clip {
            x0: region.x0 * scale,
            y0: region.y0 * scale,
            x1: region.x1 * scale,
            y1: region.y1 * scale,
        }
        .intersect(screen);
        (physical.x0 < physical.x1 && physical.y0 < physical.y1).then_some(physical)
    };
    if SceneIndex::can_index(width, height, words.len()) {
        let mut band_mask = 0u64;
        for &region in regions {
            if let Some(physical) = physical_clip(region) {
                band_mask |= band_range_mask(
                    (physical.y0 >> 5) as usize,
                    ((physical.y1 - 1) >> 5) as usize,
                );
            }
        }
        if band_mask == 0 {
            return;
        }
        let mut scene = SceneIndex::new();
        scene.prepare_lenient_bands(ui, words, logical_screen, scale as u32, band_mask);
        let palettes = FramePaletteCache::new();
        for &region in regions {
            let Some(physical) = physical_clip(region) else {
                continue;
            };
            let _ = run_region::<T, ()>(
                &scene,
                target,
                width,
                true,
                physical,
                |target, draw| {
                    draw_lenient_strip_op(
                        ui, words, &scene, &palettes, draw, target, width, scale,
                    );
                    Ok(())
                },
            );
        }
        return;
    }

    for &region in regions {
        let Some(physical) = physical_clip(region) else {
            continue;
        };
        clear_black_rect(target, width, physical);
        render_scaled_clipped_unindexed(ui, words, target, width, scale, physical);
    }
}

pub(crate) fn clear_black_rect<T: RenderTarget>(target: &mut T, stride: i32, rect: Clip) {
    let row_pixels = (rect.x1 - rect.x0) as usize;
    for y in rect.y0..rect.y1 {
        let start = (y * stride + rect.x0) as usize;
        target.clear_span(start, row_pixels);
    }
}

pub(crate) fn render_scaled_clipped<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    target: &mut T,
    width: i32,
    scale: i32,
    screen: Clip,
) {
    if screen.x0 >= screen.x1 || screen.y0 >= screen.y1 {
        return;
    }
    let (vw, vh) = ui.viewport();
    let vp_w = vw as i32;
    let vp_h = vh as i32;
    let phys_h = vp_h.saturating_mul(scale);
    if scale >= 1
        && vp_w.saturating_mul(scale) == width
        && screen.x0 >= 0
        && screen.y0 >= 0
        && screen.x1 <= width
        && screen.y1 <= phys_h
        && SceneIndex::can_index(width, phys_h, words.len())
    {
        let viewport = DamageRect::new(0, 0, vp_w, vp_h);
        let band_mask =
            band_range_mask((screen.y0 >> 5) as usize, ((screen.y1 - 1) >> 5) as usize);
        let mut scene = SceneIndex::new();
        scene.prepare_lenient_bands(ui, words, viewport, scale as u32, band_mask);
        let palettes = FramePaletteCache::new();
        let _ = run_region::<T, ()>(
            &scene,
            target,
            width,
            false,
            screen,
            |target, draw| {
                draw_lenient_strip_op(ui, words, &scene, &palettes, draw, target, width, scale);
                Ok(())
            },
        );
        return;
    }
    render_scaled_clipped_unindexed(ui, words, target, width, scale, screen);
}

fn render_scaled_clipped_unindexed<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    target: &mut T,
    width: i32,
    scale: i32,
    screen: Clip,
) {
    let mut stack: [Clip; 32] = [screen; 32];
    let mut depth: usize = 0;
    let mut clip = screen;

    let mut i = 0usize;
    while i < words.len() {
        match words[i] {
            draw_op::SCISSOR => {
                if i + 3 > words.len() || depth >= stack.len() {
                    return;
                }
                stack[depth] = clip;
                depth += 1;
                let (x, y) = xy(words[i + 1], scale);
                let (w, h) = wh(words[i + 2], scale);
                clip = screen.intersect(Clip {
                    x0: x,
                    y0: y,
                    x1: x + w,
                    y1: y + h,
                });
                i += 3;
            }
            draw_op::SCISSOR_POP => {
                if depth > 0 {
                    depth -= 1;
                    clip = stack[depth];
                } else {
                    clip = screen;
                }
                i += 1;
            }
            _ => match render_record(
                ui,
                words,
                i,
                target,
                width,
                scale,
                clip,
                PaletteHint::Unknown,
            ) {
                Some(next) => i = next,
                None => return,
            },
        }
    }
}

/// Call-local `PaletteKind` CLUT cache scoped to a single immutable `&ui` draw.
pub(crate) struct FramePaletteCache {
    entries: [core::cell::Cell<Option<(i32, usize, PaletteKind)>>; 8],
}

impl FramePaletteCache {
    pub(crate) const fn new() -> Self {
        Self {
            entries: [const { core::cell::Cell::new(None) }; 8],
        }
    }

    #[inline]
    pub(crate) fn classify(&self, handle: i32, palette: &[u8]) -> PaletteKind {
        let ptr = palette.as_ptr() as usize;
        let entry = &self.entries[handle as usize % self.entries.len()];
        if let Some((known_handle, known_ptr, kind)) = entry.get() {
            if known_handle == handle && known_ptr == ptr {
                return kind;
            }
        }
        let kind = PaletteKind::of(palette);
        entry.set(Some((handle, ptr, kind)));
        kind
    }
}

/// How [`Texels::new`] and [`gray_texture::Image::new`] classify an `INDEXED8`
/// texture's palette.
#[derive(Clone, Copy)]
pub(crate) enum PaletteHint<'a> {
    Unknown,
    Known(PaletteKind),
    Cache(&'a FramePaletteCache),
}

impl PaletteHint<'_> {
    #[inline]
    pub(crate) const fn from_known(known: Option<PaletteKind>) -> Self {
        match known {
            Some(value) => Self::Known(value),
            None => Self::Unknown,
        }
    }

    #[inline]
    pub(crate) fn classify(self, handle: i32, palette: &[u8]) -> PaletteKind {
        match self {
            Self::Known(kind) => kind,
            Self::Cache(cache) => cache.classify(handle, palette),
            Self::Unknown => PaletteKind::of(palette),
        }
    }
}

/// Draw the record at `words[at..]`, which is not a scissor, under `clip`.
/// `palette_hint` controls how an indexed texture's palette is classified;
/// see [`Texels::new`] and [`gray_texture::Image::new`].
#[allow(clippy::too_many_arguments)]
#[inline]
pub(crate) fn render_record<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    words: &[u32],
    at: usize,
    target: &mut T,
    width: i32,
    scale: i32,
    clip: Clip,
    palette_hint: PaletteHint<'_>,
) -> Option<usize> {
    let i = at;
    match words[i] {
        draw_op::RECT => {
            if i + 4 > words.len() {
                return None;
            }
            let (x, y) = xy(words[i + 1], scale);
            let (w, h) = wh(words[i + 2], scale);
            let c = clip.intersect(Clip {
                x0: x,
                y0: y,
                x1: x + w,
                y1: y + h,
            });
            if c.x0 < c.x1 && c.y0 < c.y1 {
                fill_rect(target, width, c, words[i + 3]);
            }
            Some(i + 4)
        }
        draw_op::GRAD_RECT => {
            if i + 6 > words.len() {
                return None;
            }
            let (x, y) = xy(words[i + 1], scale);
            let (w, h) = wh(words[i + 2], scale);
            grad_rect(
                target,
                width,
                clip,
                x,
                y,
                w,
                h,
                words[i + 3],
                words[i + 4],
                words[i + 5],
            );
            Some(i + 6)
        }
        draw_op::GLYPH_RUN => {
            if i + 3 > words.len() {
                return None;
            }
            let slot = (words[i + 1] & 0xff) as u8;
            let n = (words[i + 1] >> 16) as usize;
            let color = words[i + 2];
            if i + 3 + 2 * n > words.len() {
                return None;
            }
            glyph_run(
                ui,
                target,
                width,
                scale,
                clip,
                slot,
                color,
                &words[i + 3..i + 3 + 2 * n],
            );
            Some(i + 3 + 2 * n)
        }
        draw_op::TEX_QUAD => {
            if i + 9 > words.len() {
                return None;
            }
            tex_quad(ui, target, width, scale, clip, &words[i + 1..i + 9], palette_hint);
            Some(i + 9)
        }
        draw_op::TRI => {
            if i + 7 > words.len() {
                return None;
            }
            tri(target, width, scale, clip, &words[i + 1..i + 7]);
            Some(i + 7)
        }
        draw_op::TEX_TRI => {
            if i + 12 > words.len() {
                return None;
            }
            tex_tri(ui, target, width, scale, clip, &words[i + 1..i + 12], palette_hint);
            Some(i + 12)
        }
        draw_op::TEXT_RUN | draw_op::TEXT_RUN_XF => {
            let header = if words[i] == draw_op::TEXT_RUN { 8 } else { 12 };
            if i + header > words.len() {
                return None;
            }
            let payload = (words[i + 7] as usize).div_ceil(4);
            let next = i.checked_add(header)?.checked_add(payload)?;
            (next <= words.len()).then_some(next)
        }
        _ => None,
    }
}

// ---- GRAD_RECT: per-axis gouraud lerp ---------------------------------------------

const SPAN: usize = 64;

/// Room for one span of `T`, written before it is read.
struct Scratch<T>([MaybeUninit<T>; SPAN]);

impl<T: Copy> Scratch<T> {
    #[inline(always)]
    const fn new() -> Self {
        Self([const { MaybeUninit::uninit() }; SPAN])
    }

    /// Store `value(i)` for every `i < count` and return those values.
    #[inline(always)]
    fn fill(&mut self, count: usize, mut value: impl FnMut(usize) -> T) -> &mut [T] {
        let slots = &mut self.0[..count];
        for (index, slot) in slots.iter_mut().enumerate() {
            slot.write(value(index));
        }
        // SAFETY: the loop wrote every element of `slots`.
        unsafe { core::slice::from_raw_parts_mut(slots.as_mut_ptr().cast::<T>(), count) }
    }

    /// The first `count` values.
    ///
    /// # Safety
    ///
    /// The last [`fill`](Self::fill) stored at least `count` values.
    #[inline(always)]
    unsafe fn filled(&self, count: usize) -> &[T] {
        unsafe { core::slice::from_raw_parts(self.0[..count].as_ptr().cast::<T>(), count) }
    }
}

#[allow(clippy::too_many_arguments)]
fn grad_rect<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    clip: Clip,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    from: u32,
    to: u32,
    dir: u32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let c = clip.intersect(Clip {
        x0: x,
        y0: y,
        x1: x + w,
        y1: y + h,
    });
    if c.x0 >= c.x1 || c.y0 >= c.y1 {
        return;
    }
    if from == to {
        fill_rect(target, stride, c, from);
        return;
    }
    let horizontal = dir == spec::GradDir::ToLeft as u32 || dir == spec::GradDir::ToRight as u32;
    let reversed = dir == spec::GradDir::ToTop as u32 || dir == spec::GradDir::ToLeft as u32;
    let (a, b) = if reversed { (to, from) } else { (from, to) };
    if horizontal {
        let inv = 1.0f32 / w as f32;
        let mut colors = [0u32; SPAN];
        let both_opaque = (a >> 24) == 255 && (b >> 24) == 255;
        if both_opaque && c.y1 - c.y0 > 1 {
            // Shade the first row into target, then replicate to remaining rows via memcpy.
            let mut band = c.x0;
            while band < c.x1 {
                let count = ((c.x1 - band) as usize).min(SPAN);
                for (index, color) in colors[..count].iter_mut().enumerate() {
                    let px = band + index as i32;
                    let f = ((px - x) as f32 + 0.5) * inv;
                    *color = lerp_color(a, b, f);
                }
                target.blend_span((c.y0 * stride + band) as usize, &colors[..count]);
                band += count as i32;
            }
            if target.copy_first_row(stride, c) {
                return;
            }
            let mut band = c.x0;
            while band < c.x1 {
                let count = ((c.x1 - band) as usize).min(SPAN);
                for (index, color) in colors[..count].iter_mut().enumerate() {
                    let px = band + index as i32;
                    let f = ((px - x) as f32 + 0.5) * inv;
                    *color = lerp_color(a, b, f);
                }
                for py in (c.y0 + 1)..c.y1 {
                    target.blend_span((py * stride + band) as usize, &colors[..count]);
                }
                band += count as i32;
            }
            return;
        }
        let mut band = c.x0;
        while band < c.x1 {
            let count = ((c.x1 - band) as usize).min(SPAN);
            for (index, color) in colors[..count].iter_mut().enumerate() {
                let px = band + index as i32;
                let f = ((px - x) as f32 + 0.5) * inv;
                *color = lerp_color(a, b, f);
            }
            for py in c.y0..c.y1 {
                target.blend_span((py * stride + band) as usize, &colors[..count]);
            }
            band += count as i32;
        }
    } else {
        let inv = 1.0f32 / h as f32;
        let row_pixels = (c.x1 - c.x0) as usize;
        for py in c.y0..c.y1 {
            let f = ((py - y) as f32 + 0.5) * inv;
            let col = lerp_color(a, b, f);
            let (r, g, bb, al) = channels(col);
            if al == 0 {
                continue;
            }
            let start = (py * stride + c.x0) as usize;
            if al >= 255 {
                target.fill_opaque(start, row_pixels, r, g, bb);
                continue;
            }
            target.blend_fill(start, row_pixels, r, g, bb, al);
        }
    }
}

// ---- TRI: 32-bit native edge walker & mulhu division-free gouraud ------------

#[inline]
pub(crate) fn orient(ax: i64, ay: i64, bx: i64, by: i64, px: i64, py: i64) -> i64 {
    (bx - ax) * (py - ay) - (by - ay) * (px - ax)
}

#[inline]
fn orient32(ax: i32, ay: i32, bx: i32, by: i32, px: i32, py: i32) -> i32 {
    (bx - ax) * (py - ay) - (by - ay) * (px - ax)
}

#[inline]
pub(crate) fn edge_bias(u: (i64, i64), v: (i64, i64)) -> i64 {
    let left = v.1 < u.1;
    let top = v.1 == u.1 && v.0 > u.0;
    if left || top {
        0
    } else {
        1
    }
}

#[inline]
fn edge_bias32(u: (i32, i32), v: (i32, i32)) -> i32 {
    if v.1 < u.1 || (v.1 == u.1 && v.0 > u.0) {
        0
    } else {
        1
    }
}

#[inline]
pub(crate) fn div_nonnegative(n: i64, d: i64) -> i64 {
    if n <= u32::MAX as i64 && d <= u32::MAX as i64 {
        (n as u32 / d as u32) as i64
    } else {
        n / d
    }
}

pub(crate) struct TriangleRow {
    pub x: i32,
    pub end: i32,
    pub weights: [i64; 3],
    pub step: [i64; 3],
}

impl TriangleRow {
    pub fn new(
        a: (i64, i64),
        b: (i64, i64),
        c: (i64, i64),
        y: i32,
        min_x: i32,
        max_x: i32,
    ) -> Self {
        let sx = 2 * min_x as i64 + 1;
        let sy = 2 * y as i64 + 1;
        let weights = [
            orient(b.0, b.1, c.0, c.1, sx, sy),
            orient(c.0, c.1, a.0, a.1, sx, sy),
            orient(a.0, a.1, b.0, b.1, sx, sy),
        ];
        let step = [-2 * (c.1 - b.1), -2 * (a.1 - c.1), -2 * (b.1 - a.1)];
        let bias = [edge_bias(b, c), edge_bias(c, a), edge_bias(a, b)];
        Self::from_weights(weights, step, bias, min_x, max_x)
    }

    pub fn from_weights(
        mut weights: [i64; 3],
        step: [i64; 3],
        bias: [i64; 3],
        min_x: i32,
        max_x: i32,
    ) -> Self {
        let mut first = 0i64;
        let mut end = (max_x as i64 - min_x as i64).max(0);
        for ((&w, &dx), &bias) in weights.iter().zip(&step).zip(&bias) {
            if dx > 0 {
                if w < bias {
                    first = first.max(div_nonnegative(bias - w + dx - 1, dx));
                }
            } else if dx < 0 {
                if w < bias {
                    end = 0;
                } else {
                    end = end.min(div_nonnegative(w - bias, -dx) + 1);
                }
            } else if w < bias {
                end = 0;
            }
        }
        if first >= end {
            return Self {
                x: min_x,
                end: min_x,
                weights,
                step,
            };
        }
        for (w, &dx) in weights.iter_mut().zip(&step) {
            *w += first * dx;
        }
        Self {
            x: min_x + first as i32,
            end: min_x + end as i32,
            weights,
            step,
        }
    }
}

impl Iterator for TriangleRow {
    type Item = (i32, [i64; 3]);
    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        if self.x >= self.end {
            return None;
        }
        let item = (self.x, self.weights);
        self.x += 1;
        for (w, &dx) in self.weights.iter_mut().zip(&self.step) {
            *w += dx;
        }
        Some(item)
    }
}

pub(crate) struct TriangleRows {
    pub weights: [i64; 3],
    pub step: [i64; 3],
    pub row_step: [i64; 3],
    pub bias: [i64; 3],
    pub min_x: i32,
    pub max_x: i32,
}

impl TriangleRows {
    pub fn new(
        a: (i64, i64),
        b: (i64, i64),
        c: (i64, i64),
        y: i32,
        min_x: i32,
        max_x: i32,
    ) -> Self {
        let sx = 2 * min_x as i64 + 1;
        let sy = 2 * y as i64 + 1;
        Self {
            weights: [
                orient(b.0, b.1, c.0, c.1, sx, sy),
                orient(c.0, c.1, a.0, a.1, sx, sy),
                orient(a.0, a.1, b.0, b.1, sx, sy),
            ],
            step: [-2 * (c.1 - b.1), -2 * (a.1 - c.1), -2 * (b.1 - a.1)],
            row_step: [2 * (c.0 - b.0), 2 * (a.0 - c.0), 2 * (b.0 - a.0)],
            bias: [edge_bias(b, c), edge_bias(c, a), edge_bias(a, b)],
            min_x,
            max_x,
        }
    }

    #[inline]
    pub fn next_row(&mut self) -> TriangleRow {
        let row = TriangleRow::from_weights(
            self.weights,
            self.step,
            self.bias,
            self.min_x,
            self.max_x,
        );
        for (w, &dy) in self.weights.iter_mut().zip(&self.row_step) {
            *w += dy;
        }
        row
    }
}

/// Pure 32-bit `i32` triangle edge walker used whenever the triangle + clip
/// coordinate span fits within `<= 16,000` physical pixels (zero `i64` ops on
/// 32-bit ESP32-S3 Xtensa and ESP32-P4 RISC-V).
struct TriangleRow32 {
    x: i32,
    end: i32,
    weights: [i32; 3],
}

struct TriangleRows32 {
    weights: [i32; 3],
    step: [i32; 3],
    row_step: [i32; 3],
    bias: [i32; 3],
    min_x: i32,
    max_x: i32,
}

impl TriangleRows32 {
    #[inline]
    fn can_use(
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        min_x: i32,
        max_x: i32,
        min_y: i32,
        max_y: i32,
    ) -> bool {
        let lo_x = x0.min(x1).min(x2).min(min_x);
        let hi_x = x0.max(x1).max(x2).max(max_x);
        let lo_y = y0.min(y1).min(y2).min(min_y);
        let hi_y = y0.max(y1).max(y2).max(max_y);
        (hi_x as i64 - lo_x as i64) <= 16_000 && (hi_y as i64 - lo_y as i64) <= 16_000
    }

    #[inline]
    fn new(
        a: (i32, i32),
        b: (i32, i32),
        c: (i32, i32),
        y: i32,
        min_x: i32,
        max_x: i32,
    ) -> Self {
        let sx = 2 * min_x + 1;
        let sy = 2 * y + 1;
        Self {
            weights: [
                orient32(b.0, b.1, c.0, c.1, sx, sy),
                orient32(c.0, c.1, a.0, a.1, sx, sy),
                orient32(a.0, a.1, b.0, b.1, sx, sy),
            ],
            step: [-2 * (c.1 - b.1), -2 * (a.1 - c.1), -2 * (b.1 - a.1)],
            row_step: [2 * (c.0 - b.0), 2 * (a.0 - c.0), 2 * (b.0 - a.0)],
            bias: [edge_bias32(b, c), edge_bias32(c, a), edge_bias32(a, b)],
            min_x,
            max_x,
        }
    }

    #[inline(always)]
    fn next_row(&mut self) -> TriangleRow32 {
        let mut weights = self.weights;
        for (w, &dy) in self.weights.iter_mut().zip(&self.row_step) {
            *w += dy;
        }
        let mut first = 0u32;
        let mut end = (self.max_x - self.min_x).max(0) as u32;
        for i in 0..3 {
            let w = weights[i];
            let dx = self.step[i];
            let b = self.bias[i];
            if dx > 0 {
                if w < b {
                    let num = (b - w) as u32 + (dx as u32 - 1);
                    first = first.max(num / dx as u32);
                }
            } else if dx < 0 {
                if w < b {
                    end = 0;
                    break;
                } else {
                    let ndx = (-dx) as u32;
                    end = end.min(((w - b) as u32 / ndx) + 1);
                }
            } else if w < b {
                end = 0;
                break;
            }
        }
        if first >= end {
            return TriangleRow32 {
                x: self.min_x,
                end: self.min_x,
                weights,
            };
        }
        if first > 0 {
            let f = first as i32;
            weights[0] += f * self.step[0];
            weights[1] += f * self.step[1];
            weights[2] += f * self.step[2];
        }
        TriangleRow32 {
            x: self.min_x + first as i32,
            end: self.min_x + end as i32,
            weights,
        }
    }

    /// Covered `[first, end)` offset relative to `self.min_x` for the current
    /// row, advancing `self.weights` to the next row without computing per-row
    /// barycentric start weights (used by affine fixed-point UV steppers).
    #[inline(always)]
    fn next_span(&mut self) -> (i32, i32) {
        let weights = self.weights;
        for (w, &dy) in self.weights.iter_mut().zip(&self.row_step) {
            *w += dy;
        }
        let mut first = 0u32;
        let mut end = (self.max_x - self.min_x).max(0) as u32;
        let mut i = 0usize;
        while i < 3 {
            let w = weights[i];
            let dx = self.step[i];
            let b = self.bias[i];
            if dx > 0 {
                if w < b {
                    let num = (b - w) as u32 + (dx as u32 - 1);
                    first = first.max(num / dx as u32);
                }
            } else if dx < 0 {
                if w < b {
                    return (0, 0);
                }
                let ndx = (-dx) as u32;
                end = end.min(((w - b) as u32 / ndx) + 1);
            } else if w < b {
                return (0, 0);
            }
            i += 1;
        }
        (first as i32, end as i32)
    }
}

/// Exact division `n / area` for `0 <= n < 256 * area` and `1 <= area <= 8_388_608`
/// using a single 32x32->64 high-half multiply (`mulhu` on 32-bit RISC-V/Xtensa)
/// and right shift.
#[derive(Clone, Copy)]
enum ExactDivArea {
    Shift(u32),
    Magic { magic: u32, shift: u32 },
    Fallback(u32),
}

impl ExactDivArea {
    #[inline]
    fn new(area: u32) -> Self {
        debug_assert!(area >= 1);
        if area.is_power_of_two() {
            Self::Shift(area.trailing_zeros())
        } else if area <= 8_388_608 {
            let k = 31 - area.leading_zeros();
            let s = 32 + k;
            let m = ((1u64 << s) + area as u64 - 1) / area as u64;
            Self::Magic {
                magic: m as u32,
                shift: k,
            }
        } else {
            Self::Fallback(area)
        }
    }

    /// `(magic, shift)` with `n / area == ((n * magic) >> 32) >> shift`.
    #[inline]
    fn reciprocal(self) -> Option<(u32, u32)> {
        match self {
            Self::Shift(k) => Some((1 << 31, k.checked_sub(1)?)),
            Self::Magic { magic, shift } => Some((magic, shift)),
            Self::Fallback(_) => None,
        }
    }

    #[inline(always)]
    fn div(self, n: u32) -> u32 {
        match self {
            Self::Shift(k) => n >> k,
            Self::Magic { magic, shift } => {
                let hi = ((n as u64 * magic as u64) >> 32) as u32;
                hi >> shift
            }
            Self::Fallback(d) => n / d,
        }
    }
}

fn tri<T: RenderTarget>(target: &mut T, stride: i32, scale: i32, clip: Clip, p: &[u32]) {
    let (x0, y0) = xy(p[0], scale);
    let (mut x1, mut y1) = xy(p[1], scale);
    let (mut x2, mut y2) = xy(p[2], scale);
    let c0 = p[3];
    let (mut c1, mut c2) = (p[4], p[5]);

    let min_x = x0.min(x1).min(x2).max(clip.x0);
    let max_x = x0.max(x1).max(x2).min(clip.x1);
    let min_y = y0.min(y1).min(y2).max(clip.y0);
    let max_y = y0.max(y1).max(y2).min(clip.y1);
    if min_x >= max_x || min_y >= max_y {
        return;
    }

    let (ax, ay) = (2 * x0 as i64, 2 * y0 as i64);
    let (mut bx, mut by) = (2 * x1 as i64, 2 * y1 as i64);
    let (mut cx, mut cy) = (2 * x2 as i64, 2 * y2 as i64);
    let mut area = orient(ax, ay, bx, by, cx, cy);
    if area == 0 {
        return;
    }
    if area < 0 {
        core::mem::swap(&mut bx, &mut cx);
        core::mem::swap(&mut by, &mut cy);
        core::mem::swap(&mut x1, &mut x2);
        core::mem::swap(&mut y1, &mut y2);
        core::mem::swap(&mut c1, &mut c2);
        area = -area;
    }

    let (r0, g0, b0, a0) = channels(c0);
    let (r1, g1, b1, a1) = channels(c1);
    let (r2, g2, b2, a2) = channels(c2);
    if a0 == 0 && a1 == 0 && a2 == 0 {
        return;
    }
    let flat = c0 == c1 && c1 == c2;
    let use_32 = TriangleRows32::can_use(x0, y0, x1, y1, x2, y2, min_x, max_x, min_y, max_y);

    if flat {
        if use_32 {
            let mut rows = TriangleRows32::new(
                (2 * x0, 2 * y0),
                (2 * x1, 2 * y1),
                (2 * x2, 2 * y2),
                min_y,
                min_x,
                max_x,
            );
            if a0 >= 255 {
                for py in min_y..max_y {
                    let row = rows.next_row();
                    if row.x < row.end {
                        target.fill_opaque(
                            (py * stride + row.x) as usize,
                            (row.end - row.x) as usize,
                            r0,
                            g0,
                            b0,
                        );
                    }
                }
            } else {
                let mut blender = SpanBlender::new([r0, g0, b0, a0], target.fast());
                for py in min_y..max_y {
                    let row = rows.next_row();
                    if row.x < row.end {
                        let start = (py * stride + row.x) as usize;
                        let len = (row.end - row.x) as usize;
                        if !blender.blend(target, start, len) {
                            target.blend_fill(start, len, r0, g0, b0, a0);
                        }
                    }
                }
            }
            return;
        }
        let mut rows = TriangleRows::new((ax, ay), (bx, by), (cx, cy), min_y, min_x, max_x);
        for py in min_y..max_y {
            let row = rows.next_row();
            if row.x >= row.end {
                continue;
            }
            let start = (py * stride + row.x) as usize;
            let len = (row.end - row.x) as usize;
            if a0 >= 255 {
                target.fill_opaque(start, len, r0, g0, b0);
            } else {
                target.blend_fill(start, len, r0, g0, b0, a0);
            }
        }
        return;
    }

    let half = area / 2;
    if area
        .checked_mul(255)
        .and_then(|numerator| numerator.checked_add(half))
        .is_some_and(|numerator| numerator <= u32::MAX as i64)
    {
        let (area_u, half_u) = (area as u32, half as u32);
        let divider = ExactDivArea::new(area_u);
        let channel = [(r0, r1, r2), (g0, g1, g2), (b0, b1, b2), (a0, a1, a2)];

        if use_32 {
            let mut rows = TriangleRows32::new(
                (2 * x0, 2 * y0),
                (2 * x1, 2 * y1),
                (2 * x2, 2 * y2),
                min_y,
                min_x,
                max_x,
            );
            let step = rows.step;
            let numerator_step = channel.map(|(v0, v1, v2)| {
                (v0 as i64 * step[0] as i64
                    + v1 as i64 * step[1] as i64
                    + v2 as i64 * step[2] as i64) as u32
            });
            let opaque = a0 & a1 & a2 == 255;
            let mut colors = [0u32; SPAN];
            if let Some((magic, shift)) = divider.reciprocal() {
                let divide = |n: u32| ((u64::from(n) * u64::from(magic)) >> 32) as u32 >> shift;
                #[cfg(pocket_simd_blend)]
                let vertex_alpha = (a0 == a1 && a1 == a2).then_some(a0);
                // The same quotients with 16 fraction bits.
                let fixed_step = numerator_step.map(|step| {
                    ((i64::from(step as i32) * i64::from(magic)) >> (16 + shift)) as u32
                });
                for py in min_y..max_y {
                    let row = rows.next_row();
                    if row.x >= row.end {
                        continue;
                    }
                    let [w0, w1, w2] = row.weights.map(|w| w as u32);
                    let mut num = channel.map(|(v0, v1, v2)| v0 * w0 + v1 * w1 + v2 * w2 + half_u);
                    let start = (py * stride + row.x) as usize;
                    let len = (row.end - row.x) as usize;
                    if target.fast() {
                        if let Some(pixels) = target.rgb565_span(start, len) {
                            let at = num.map(|n| {
                                ((u64::from(n) * u64::from(magic)) >> (16 + shift)) as u32
                            });
                            fast::ramp(pixels, at, fixed_step, opaque);
                            continue;
                        }
                    }
                    if opaque {
                        if let Some(pixels) = target.rgb565_span(start, len) {
                            let ([r, g, b, _], [dr, dg, db, _]) = (num, numerator_step);
                            rgb565::ramp(pixels, [r, g, b], [dr, dg, db], magic, shift);
                            continue;
                        }
                    }
                    let mut px = row.x;
                    #[cfg(pocket_simd_blend)]
                    if opaque || len >= 8 {
                        let alpha = match vertex_alpha {
                            Some(alpha) => alpha,
                            None if numerator_step[3] == 0 => divide(num[3]),
                            None => u32::MAX,
                        };
                        if alpha == 0 {
                            continue;
                        }
                        px += target.blend_gouraud_magic(
                            start, len, &mut num, &numerator_step, magic, shift, alpha,
                        ) as i32;
                    }
                    while px < row.end {
                        let count = ((row.end - px) as usize).min(SPAN);
                        #[cfg(pocket_simd_blend)]
                        span::gouraud(&mut colors[..count], &mut num, &numerator_step, magic, shift);
                        #[cfg(not(pocket_simd_blend))]
                        for color in &mut colors[..count] {
                            *color = divide(num[0])
                                | (divide(num[1]) << 8)
                                | (divide(num[2]) << 16)
                                | (divide(num[3]) << 24);
                            for (n, &s) in num.iter_mut().zip(&numerator_step) {
                                *n = n.wrapping_add(s);
                            }
                        }
                        target.blend_span((py * stride + px) as usize, &colors[..count]);
                        px += count as i32;
                    }
                }
                return;
            }
            for py in min_y..max_y {
                let row = rows.next_row();
                if row.x >= row.end {
                    continue;
                }
                let [w0, w1, w2] = row.weights.map(|w| w as u32);
                let mut num =
                    channel.map(|(v0, v1, v2)| v0 * w0 + v1 * w1 + v2 * w2 + half_u);
                let mut px = row.x;
                while px < row.end {
                    let count = ((row.end - px) as usize).min(SPAN);
                    for color in &mut colors[..count] {
                        *color = divider.div(num[0])
                            | (divider.div(num[1]) << 8)
                            | (divider.div(num[2]) << 16)
                            | (divider.div(num[3]) << 24);
                        num[0] = num[0].wrapping_add(numerator_step[0]);
                        num[1] = num[1].wrapping_add(numerator_step[1]);
                        num[2] = num[2].wrapping_add(numerator_step[2]);
                        num[3] = num[3].wrapping_add(numerator_step[3]);
                    }
                    target.blend_span((py * stride + px) as usize, &colors[..count]);
                    px += count as i32;
                }
            }
            return;
        }

        let mut rows = TriangleRows::new((ax, ay), (bx, by), (cx, cy), min_y, min_x, max_x);
        let step = rows.step;
        let numerator_step = channel.map(|(v0, v1, v2)| {
            (v0 as i64 * step[0] + v1 as i64 * step[1] + v2 as i64 * step[2]) as u32
        });
        let mut colors = [0u32; SPAN];
        for py in min_y..max_y {
            let row = rows.next_row();
            if row.x >= row.end {
                continue;
            }
            let [w0, w1, w2] = row.weights.map(|w| w as u32);
            let mut num =
                channel.map(|(v0, v1, v2)| v0 * w0 + v1 * w1 + v2 * w2 + half_u);
            let mut px = row.x;
            while px < row.end {
                let count = ((row.end - px) as usize).min(SPAN);
                for color in &mut colors[..count] {
                    *color = divider.div(num[0])
                        | (divider.div(num[1]) << 8)
                        | (divider.div(num[2]) << 16)
                        | (divider.div(num[3]) << 24);
                    for (n, &s) in num.iter_mut().zip(&numerator_step) {
                        *n = n.wrapping_add(s);
                    }
                }
                target.blend_span((py * stride + px) as usize, &colors[..count]);
                px += count as i32;
            }
        }
        return;
    }

    let mut rows = TriangleRows::new((ax, ay), (bx, by), (cx, cy), min_y, min_x, max_x);
    for py in min_y..max_y {
        for (px, [w0, w1, w2]) in rows.next_row() {
            let mix = |v0: u32, v1: u32, v2: u32| {
                ((v0 as i64 * w0 + v1 as i64 * w1 + v2 as i64 * w2 + half) / area) as u32
            };
            target.blend(
                (py * stride + px) as usize,
                mix(r0, r1, r2),
                mix(g0, g1, g2),
                mix(b0, b1, b2),
                mix(a0, a1, a2),
            );
        }
    }
}

// ---- GLYPH_RUN: direct A8 coverage blending ---------------------------------------

#[inline]
pub fn coverage_index(
    destination_px: i32,
    output_scale: i32,
    atlas_density: i32,
    limit: i32,
) -> usize {
    ((((2 * destination_px + 1) * atlas_density) / (2 * output_scale)).clamp(0, limit - 1)) as usize
}

#[allow(clippy::too_many_arguments)]
fn glyph_run<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    target: &mut T,
    stride: i32,
    output_scale: i32,
    clip: Clip,
    slot: u8,
    color: u32,
    glyphs: &[u32],
) {
    let Some(atlas) = ui.font_atlas(slot) else {
        return;
    };
    let (r, g, b, a) = channels(color);
    if a == 0 {
        return;
    }
    let cell_w = atlas.cell_w as i32 * output_scale;
    let cell_h = atlas.cell_h as i32 * output_scale;
    let atlas_density = atlas.raster_density as i32;
    let coverage_w = atlas.coverage_width() as i32;
    let coverage_h = atlas.coverage_height() as i32;
    let bpr = atlas.bytes_per_row();
    let direct_1to1 = output_scale == atlas_density;

    let mut sink = CoverageSink::new(target, stride, clip, [r, g, b, a]);
    sink.text = true;
    if direct_1to1 {
        for pair in glyphs.as_chunks::<2>().0.iter() {
            let (gx, gy) = xy(pair[0], output_scale);
            let gid = (pair[1] & 0xffff) as u16;
            if gid >= atlas.glyph_count {
                continue;
            }
            let x0 = gx.max(clip.x0);
            let x1 = (gx + cell_w).min(clip.x1);
            let y0 = gy.max(clip.y0);
            let y1 = (gy + cell_h).min(clip.y1);
            if x0 >= x1 || y0 >= y1 {
                continue;
            }
            let first = (y0 - gy) as usize * bpr + (x0 - gx) as usize;
            sink.rect(
                x0,
                y0,
                (x1 - x0) as usize,
                (y1 - y0) as usize,
                &atlas.glyph_rows(gid)[first..],
                bpr,
            );
        }
        return;
    }

    let mut columns = [0usize; SPAN];
    let mut cov_buf = [0u8; SPAN];
    for pair in glyphs.as_chunks::<2>().0.iter() {
        let (gx, gy) = xy(pair[0], output_scale);
        let gid = (pair[1] & 0xffff) as u16;
        if gid >= atlas.glyph_count {
            continue;
        }
        let x0 = gx.max(clip.x0);
        let x1 = (gx + cell_w).min(clip.x1);
        let y0 = gy.max(clip.y0);
        let y1 = (gy + cell_h).min(clip.y1);
        if x0 >= x1 || y0 >= y1 {
            continue;
        }
        let rows = atlas.glyph_rows(gid);
        let mut band = x0;
        while band < x1 {
            let count = ((x1 - band) as usize).min(SPAN);
            for (index, column) in columns[..count].iter_mut().enumerate() {
                let px = band + index as i32;
                *column = coverage_index(px - gx, output_scale, atlas_density, coverage_w);
            }
            for py in y0..y1 {
                let sy = coverage_index(py - gy, output_scale, atlas_density, coverage_h);
                let row = &rows[sy * bpr..];
                for (dst_cov, &cx) in cov_buf[..count].iter_mut().zip(&columns[..count]) {
                    *dst_cov = row[cx];
                }
                sink.rect(band, py, count, 1, &cov_buf[..count], count);
            }
            band += count as i32;
        }
    }
}

// ---- texel fetch + samplers ----------------------------------------------------------

#[inline]
pub fn texel(view: &TexView, idx: usize) -> Option<(u32, u32, u32, u32)> {
    match view.format {
        spec::tex_format::GRAY8 => {
            let y = view.pixels[idx] as u32;
            Some((y, y, y, 255))
        }
        spec::tex_format::GRAY_ALPHA8 => {
            let y = view.pixels[idx * 2] as u32;
            Some((y, y, y, view.pixels[idx * 2 + 1] as u32))
        }
        spec::tex_format::A8 => Some((255, 255, 255, view.pixels[idx] as u32)),
        spec::tex_format::BGR565 => {
            let o = idx * 2;
            let px16 = view.pixels[o] as u32 | ((view.pixels[o + 1] as u32) << 8);
            let r5 = px16 & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = (px16 >> 11) & 0x1f;
            Some((
                (r5 << 3) | (r5 >> 2),
                (g6 << 2) | (g6 >> 4),
                (b5 << 3) | (b5 >> 2),
                255,
            ))
        }
        spec::tex_format::RGB565 => {
            // RGB565: u16 LE, R5:G6:B5 (red in the high bits). Always
            // opaque — there is no alpha channel to expand.
            let o = idx * 2;
            let px16 = view.pixels[o] as u32 | ((view.pixels[o + 1] as u32) << 8);
            let r5 = (px16 >> 11) & 0x1f;
            let g6 = (px16 >> 5) & 0x3f;
            let b5 = px16 & 0x1f;
            Some((
                (r5 << 3) | (r5 >> 2),
                (g6 << 2) | (g6 >> 4),
                (b5 << 3) | (b5 >> 2),
                255,
            ))
        }
        spec::tex_format::RGBA8 => {
            let o = idx * 4;
            Some((
                view.pixels[o] as u32,
                view.pixels[o + 1] as u32,
                view.pixels[o + 2] as u32,
                view.pixels[o + 3] as u32,
            ))
        }
        spec::tex_format::ABGR4444 => {
            let o = idx * 2;
            let px16 = view.pixels[o] as u32 | ((view.pixels[o + 1] as u32) << 8);
            Some((
                (px16 & 0xf) * 17,
                ((px16 >> 4) & 0xf) * 17,
                ((px16 >> 8) & 0xf) * 17,
                ((px16 >> 12) & 0xf) * 17,
            ))
        }
        spec::tex_format::INDEXED8 => {
            let pal = view.palette?;
            let o = view.pixels[idx] as usize * 4;
            Some((
                pal[o] as u32,
                pal[o + 1] as u32,
                pal[o + 2] as u32,
                pal[o + 3] as u32,
            ))
        }
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinearSample {
    pub x0: u32,
    pub y0: u32,
    pub x1: u32,
    pub y1: u32,
    pub fx: u32,
    pub fy: u32,
}

#[inline]
pub fn linear_sample_coordinates(width: u32, height: u32, u: f32, v: f32) -> Option<LinearSample> {
    if width == 0 || height == 0 {
        return None;
    }
    Some(linear_sample_unchecked(width, height, u, v))
}

#[inline(always)]
fn linear_sample_unchecked(width: u32, height: u32, u: f32, v: f32) -> LinearSample {
    let (tw_max, th_max) = (width as i32 - 1, height as i32 - 1);
    let uf = (u * width as f32 * 256.0) as i32 - 128;
    let vf = (v * height as f32 * 256.0) as i32 - 128;
    let x0 = (uf >> 8).clamp(0, tw_max);
    let y0 = (vf >> 8).clamp(0, th_max);
    LinearSample {
        x0: x0 as u32,
        y0: y0 as u32,
        x1: (x0 + 1).min(tw_max) as u32,
        y1: (y0 + 1).min(th_max) as u32,
        fx: (uf & 255) as u32,
        fy: (vf & 255) as u32,
    }
}

#[inline]
fn sample_linear(view: &TexView, u: f32, v: f32) -> Option<(u32, u32, u32, u32)> {
    let sample = linear_sample_coordinates(view.w, view.h, u, v)?;
    let w = view.w as usize;
    let c00 = texel(view, sample.y0 as usize * w + sample.x0 as usize)?;
    let c01 = texel(view, sample.y0 as usize * w + sample.x1 as usize)?;
    let c10 = texel(view, sample.y1 as usize * w + sample.x0 as usize)?;
    let c11 = texel(view, sample.y1 as usize * w + sample.x1 as usize)?;
    let lerp8 = |a: u32, b: u32, f: u32| (a * (256 - f) + b * f) >> 8;
    let mix = |c0: u32, c1: u32, c2: u32, c3: u32| {
        lerp8(
            lerp8(c0, c1, sample.fx),
            lerp8(c2, c3, sample.fx),
            sample.fy,
        )
    };
    Some((
        mix(c00.0, c01.0, c10.0, c11.0),
        mix(c00.1, c01.1, c10.1, c11.1),
        mix(c00.2, c01.2, c10.2, c11.2),
        mix(c00.3, c01.3, c10.3, c11.3),
    ))
}

#[inline]
pub(crate) fn is_white_alpha_clut(palette: &[u8]) -> bool {
    if palette.len() < 1024 {
        return false;
    }
    if let Some(words) = aligned_words::<u32>(&palette[..1024]) {
        let mut expected = 0x00ff_ffffu32;
        for &w in words {
            if u32::from_le(w) != expected {
                return false;
            }
            expected = expected.wrapping_add(0x0100_0000);
        }
        true
    } else {
        for (i, chunk) in palette[..1024].chunks_exact(4).enumerate() {
            if *chunk != [255, 255, 255, i as u8] {
                return false;
            }
        }
        true
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PaletteKind {
    WhiteAlpha,
    GrayRamp,
    GrayAlpha,
    Color,
}

impl PaletteKind {
    fn of(palette: &[u8]) -> Self {
        if is_white_alpha_clut(palette) {
            return Self::WhiteAlpha;
        }
        let mut ramp = true;
        for (i, c) in palette.as_chunks::<4>().0.iter().take(256).enumerate() {
            if c[0] != c[1] || c[0] != c[2] {
                return Self::Color;
            }
            ramp &= c[0] == i as u8 && c[3] == 255;
        }
        if ramp {
            Self::GrayRamp
        } else {
            Self::GrayAlpha
        }
    }
}

#[derive(Clone, Copy)]
enum Texels<'a> {
    Bgr565(&'a [u8]),
    Rgb565(&'a [u8]),
    Rgba8888(&'a [u8]),
    Rgba4444(&'a [u8]),
    WhiteAlpha(&'a [u8]),
    Indexed(&'a [u8], &'a [u8]),
}

impl<'a> Texels<'a> {
    /// Classify `view`'s texels, using `palette_hint` to avoid re-scanning
    /// an `INDEXED8` palette when a caller has already classified or cached it.
    fn new(view: &TexView<'a>, handle: i32, palette_hint: PaletteHint<'_>) -> Option<Self> {
        let texels = (view.w as usize).checked_mul(view.h as usize)?;
        if texels == 0 || texels > i32::MAX as usize {
            return None;
        }
        let slice_for = |bpp: usize| -> Option<&'a [u8]> {
            let bytes = texels.checked_mul(bpp)?;
            view.pixels.get(..bytes)
        };
        match view.format {
            spec::tex_format::BGR565 => Some(Self::Bgr565(slice_for(2)?)),
            spec::tex_format::RGB565 => Some(Self::Rgb565(slice_for(2)?)),
            spec::tex_format::RGBA8 => Some(Self::Rgba8888(slice_for(4)?)),
            spec::tex_format::ABGR4444 => Some(Self::Rgba4444(slice_for(2)?)),
            spec::tex_format::INDEXED8 => {
                let pixels = slice_for(1)?;
                let palette = view.palette.and_then(|pal| pal.get(..1024))?;
                let white_alpha = match palette_hint {
                    PaletteHint::Known(kind) => kind == PaletteKind::WhiteAlpha,
                    PaletteHint::Cache(cache) => {
                        cache.classify(handle, palette) == PaletteKind::WhiteAlpha
                    }
                    PaletteHint::Unknown => is_white_alpha_clut(palette),
                };
                if white_alpha {
                    Some(Self::WhiteAlpha(pixels))
                } else {
                    Some(Self::Indexed(pixels, palette))
                }
            }
            _ => None,
        }
    }
}

/// Word-aligned 16-bit opaque texel storage for direct RGB565 target writes.
#[derive(Clone, Copy)]
enum Packed565<'a> {
    Rgb565(&'a [u16]),
    Bgr565(&'a [u16]),
}

trait Fetch: Copy {
    fn fetch(self, index: usize) -> u32;

    #[cfg(any(pocket_simd_linear, pocket_simd_modulate))]
    #[inline(always)]
    fn rgba8(&self) -> Option<&[u8]> {
        None
    }

    #[inline(always)]
    fn packed_565(&self) -> Option<Packed565<'_>> {
        None
    }
}

#[derive(Clone, Copy)]
pub(crate) struct FetchBgr565Words<'a>(&'a [u16]);
#[derive(Clone, Copy)]
struct FetchBgr565Bytes<'a>(&'a [u8]);
#[derive(Clone, Copy)]
pub(crate) struct FetchRgb565Words<'a>(&'a [u16]);
#[derive(Clone, Copy)]
struct FetchRgb565Bytes<'a>(&'a [u8]);
#[derive(Clone, Copy)]
struct FetchRgba8888Words<'a>(&'a [u32]);
#[derive(Clone, Copy)]
struct FetchRgba8888Bytes<'a>(&'a [u8]);
#[derive(Clone, Copy)]
struct FetchRgba4444Words<'a>(&'a [u16]);
#[derive(Clone, Copy)]
struct FetchRgba4444Bytes<'a>(&'a [u8]);
#[derive(Clone, Copy)]
struct FetchIndexedLut<'a>(&'a [u8], &'a [u32; 256]);

#[inline(always)]
fn expand_psm5650(px16: u32) -> u32 {
    let r5 = px16 & 0x1f;
    let g6 = (px16 >> 5) & 0x3f;
    let b5 = (px16 >> 11) & 0x1f;
    ((r5 << 3) | (r5 >> 2))
        | (((g6 << 2) | (g6 >> 4)) << 8)
        | (((b5 << 3) | (b5 >> 2)) << 16)
        | 0xff00_0000
}

#[inline(always)]
fn expand_rgb565(px16: u32) -> u32 {
    let r5 = (px16 >> 11) & 0x1f;
    let g6 = (px16 >> 5) & 0x3f;
    let b5 = px16 & 0x1f;
    ((r5 << 3) | (r5 >> 2))
        | (((g6 << 2) | (g6 >> 4)) << 8)
        | (((b5 << 3) | (b5 >> 2)) << 16)
        | 0xff00_0000
}

#[inline(always)]
fn expand_psm4444(px16: u32) -> u32 {
    ((px16 & 0xf) * 17)
        | ((((px16 >> 4) & 0xf) * 17) << 8)
        | ((((px16 >> 8) & 0xf) * 17) << 16)
        | ((((px16 >> 12) & 0xf) * 17) << 24)
}

impl Fetch for FetchBgr565Words<'_> {
    #[inline(always)]
    fn packed_565(&self) -> Option<Packed565<'_>> {
        Some(Packed565::Bgr565(self.0))
    }

    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        expand_psm5650(u16::from_le(self.0[index]) as u32)
    }
}

impl Fetch for FetchBgr565Bytes<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        let o = index * 2;
        expand_psm5650(u16::from_le_bytes([self.0[o], self.0[o + 1]]) as u32)
    }
}

impl Fetch for FetchRgb565Words<'_> {
    #[inline(always)]
    fn packed_565(&self) -> Option<Packed565<'_>> {
        Some(Packed565::Rgb565(self.0))
    }

    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        expand_rgb565(u16::from_le(self.0[index]) as u32)
    }
}

impl Fetch for FetchRgb565Bytes<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        let o = index * 2;
        expand_rgb565(u16::from_le_bytes([self.0[o], self.0[o + 1]]) as u32)
    }
}

impl Fetch for FetchRgba8888Words<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        u32::from_le(self.0[index])
    }

    #[cfg(any(pocket_simd_linear, pocket_simd_modulate))]
    #[inline(always)]
    fn rgba8(&self) -> Option<&[u8]> {
        Some(span::rgba_bytes(self.0).as_flattened())
    }
}

impl Fetch for FetchRgba8888Bytes<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        let o = index * 4;
        u32::from_le_bytes([self.0[o], self.0[o + 1], self.0[o + 2], self.0[o + 3]])
    }

    #[cfg(any(pocket_simd_linear, pocket_simd_modulate))]
    #[inline(always)]
    fn rgba8(&self) -> Option<&[u8]> {
        Some(self.0)
    }
}

impl Fetch for FetchRgba4444Words<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        expand_psm4444(u16::from_le(self.0[index]) as u32)
    }
}

impl Fetch for FetchRgba4444Bytes<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        let o = index * 2;
        expand_psm4444(u16::from_le_bytes([self.0[o], self.0[o + 1]]) as u32)
    }
}

impl Fetch for FetchIndexedLut<'_> {
    #[inline(always)]
    fn fetch(self, index: usize) -> u32 {
        self.1[self.0[index] as usize]
    }
}

#[inline]
fn decode_clut_u32(palette: &[u8]) -> [u32; 256] {
    let mut lut = [0u32; 256];
    for (dst, chunk) in lut.iter_mut().zip(palette[..1024].chunks_exact(4)) {
        *dst = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    lut
}

#[inline]
fn modulate_color(color: u32, [mr, mg, mb, ma]: [u32; 4]) -> u32 {
    let (r, g, b, a) = channels(color);
    div255(r * mr) | (div255(g * mg) << 8) | (div255(b * mb) << 16) | (div255(a * ma) << 24)
}

#[inline]
fn modulate_span(colors: &mut [u32], m: [u32; 4]) {
    #[cfg(pocket_simd_modulate)]
    let colors = {
        let done = span::modulate_prefix(colors, None, m);
        &mut colors[done..]
    };
    if m[0] & m[1] & m[2] == 255 {
        // A fading image: white leaves the color as it is.
        for color in colors {
            *color = (*color & 0x00ff_ffff) | (div255((*color >> 24) * m[3]) << 24);
        }
        return;
    }
    for color in colors {
        *color = modulate_color(*color, m);
    }
}

/// Swap the red and blue 5-bit fields of a little-endian 565 word.
#[inline(always)]
fn swap_rb565(v: u16) -> u16 {
    bgr565_to_rgb565(u16::from_le(v)).to_le()
}

/// Copy a contiguous run of little-endian BGR565 words into RGB565 words,
/// swapping red and blue two pixels at a time when both spans share 32-bit
/// alignment.
fn copy_bgr565_words(src: &[u16], dst: &mut [u16]) {
    debug_assert_eq!(src.len(), dst.len());
    // SAFETY: any 4-byte aligned pair of u16 is a valid u32.
    let (s_head, s_body, s_tail) = unsafe { src.align_to::<u32>() };
    let (d_head, d_body, d_tail) = unsafe { dst.align_to_mut::<u32>() };
    if s_head.len() == d_head.len() && s_body.len() == d_body.len() {
        for (d, &s) in d_head.iter_mut().zip(s_head) {
            *d = swap_rb565(s);
        }
        for (d, &s) in d_body.iter_mut().zip(s_body) {
            let w = u32::from_le(s);
            let swapped = ((w & 0x001f_001f) << 11)
                | (w & 0x07e0_07e0)
                | ((w >> 11) & 0x001f_001f);
            *d = swapped.to_le();
        }
        for (d, &s) in d_tail.iter_mut().zip(s_tail) {
            *d = swap_rb565(s);
        }
    } else {
        for (d, &s) in dst.iter_mut().zip(src) {
            *d = swap_rb565(s);
        }
    }
}

#[inline(always)]
fn lerp_horiz(c0: u32, c1: u32, fx: u32) -> u32 {
    if c0 == c1 || fx == 0 {
        return c0;
    }
    if ((c0 | c1) >> 24) == 0 {
        return 0;
    }
    const LANES: u32 = 0x00ff_00ff;
    let ifx = 256 - fx;
    let rb = (((c0 & LANES) * ifx + (c1 & LANES) * fx) >> 8) & LANES;
    let ga = (((c0 >> 8) & LANES) * ifx + ((c1 >> 8) & LANES) * fx) & 0xff00_ff00;
    rb | ga
}
#[inline(always)]
fn lerp_neighbours(c00: u32, c01: u32, c10: u32, c11: u32, fx: u32, fy: u32) -> u32 {
    if ((c00 | c01 | c10 | c11) >> 24) == 0 {
        return 0;
    }
    if c00 == c01 && c00 == c10 && c00 == c11 {
        return c00;
    }
    if fy == 0 {
        return lerp_horiz(c00, c01, fx);
    }
    const LANES: u32 = 0x00ff_00ff;
    let ifx = 256 - fx;
    let ify = 256 - fy;
    let lerp = |a: u32, b: u32, inv_f: u32, f: u32| ((a * inv_f + b * f) >> 8) & LANES;
    let rb = lerp(
        lerp(c00 & LANES, c01 & LANES, ifx, fx),
        lerp(c10 & LANES, c11 & LANES, ifx, fx),
        ify,
        fy,
    );
    let ga = lerp(
        lerp((c00 >> 8) & LANES, (c01 >> 8) & LANES, ifx, fx),
        lerp((c10 >> 8) & LANES, (c11 >> 8) & LANES, ifx, fx),
        ify,
        fy,
    ) << 8;
    rb | ga
}

#[inline(always)]
fn lerp_alpha_neighbours(a00: u8, a01: u8, a10: u8, a11: u8, fx: u32, fy: u32) -> u8 {
    let or_all = a00 | a01 | a10 | a11;
    if or_all == 0 {
        return 0;
    }
    if (a00 & a01 & a10 & a11) == 255 {
        return 255;
    }
    let ifx = 256 - fx;
    let top = (a00 as u32 * ifx + a01 as u32 * fx) >> 8;
    if fy == 0 {
        return top as u8;
    }
    let bot = (a10 as u32 * ifx + a11 as u32 * fx) >> 8;
    ((top * (256 - fy) + bot * fy) >> 8) as u8
}

macro_rules! with_rgba_fetch {
    ($texels:expr, $mod_opt:expr, $fetch:ident, $post_mod:ident => $body:expr) => {
        match $texels {
            Texels::Bgr565(pixels) => {
                let $post_mod = $mod_opt;
                if let Some(words) = aligned_words::<u16>(pixels) {
                    let $fetch = FetchBgr565Words(words);
                    $body
                } else {
                    let $fetch = FetchBgr565Bytes(pixels);
                    $body
                }
            }
            Texels::Rgb565(pixels) => {
                let $post_mod = $mod_opt;
                if let Some(words) = aligned_words::<u16>(pixels) {
                    let $fetch = FetchRgb565Words(words);
                    $body
                } else {
                    let $fetch = FetchRgb565Bytes(pixels);
                    $body
                }
            }
            Texels::Rgba8888(pixels) => {
                let $post_mod = $mod_opt;
                if let Some(words) = aligned_words::<u32>(pixels) {
                    let $fetch = FetchRgba8888Words(words);
                    $body
                } else {
                    let $fetch = FetchRgba8888Bytes(pixels);
                    $body
                }
            }
            Texels::Rgba4444(pixels) => {
                let $post_mod = $mod_opt;
                if let Some(words) = aligned_words::<u16>(pixels) {
                    let $fetch = FetchRgba4444Words(words);
                    $body
                } else {
                    let $fetch = FetchRgba4444Bytes(pixels);
                    $body
                }
            }
            Texels::Indexed(pixels, palette) => {
                let lut = decode_clut_u32(palette);
                // Pre-modulating the CLUT is ONLY exact for `nearest` sampling
                // (bilinear must lerp unmodulated texels first, then modulate).
                let $post_mod = $mod_opt;
                let $fetch = FetchIndexedLut(pixels, &lut);
                $body
            }
            Texels::WhiteAlpha(_) => unreachable!("handled by white-alpha fast path"),
        }
    };
}

// ---- TEX_TRI: monomorphized barycentric textured triangle --------------------

fn tex_tri<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    target: &mut T,
    stride: i32,
    scale: i32,
    clip: Clip,
    p: &[u32],
    palette_hint: PaletteHint<'_>,
) {
    let handle = p[0] as i32;
    let (x0, y0) = xy(p[1], scale);
    let (u0, v0) = (f32::from_bits(p[2]), f32::from_bits(p[3]));
    let (mut x1, mut y1) = xy(p[4], scale);
    let (mut u1, mut v1) = (f32::from_bits(p[5]), f32::from_bits(p[6]));
    let (mut x2, mut y2) = xy(p[7], scale);
    let (mut u2, mut v2) = (f32::from_bits(p[8]), f32::from_bits(p[9]));
    let modulate = p[10];
    let Some(view) = ui.texture(handle) else {
        return;
    };
    let min_x = x0.min(x1).min(x2).max(clip.x0);
    let max_x = x0.max(x1).max(x2).min(clip.x1);
    let min_y = y0.min(y1).min(y2).max(clip.y0);
    let max_y = y0.max(y1).max(y2).min(clip.y1);
    if min_x >= max_x || min_y >= max_y {
        return;
    }
    let (mr, mg, mb, ma) = channels(modulate);
    if ma == 0 {
        return;
    }
    let (ax, ay) = (2 * x0 as i64, 2 * y0 as i64);
    let (mut bx, mut by) = (2 * x1 as i64, 2 * y1 as i64);
    let (mut cx, mut cy) = (2 * x2 as i64, 2 * y2 as i64);
    let mut area = orient(ax, ay, bx, by, cx, cy);
    if area == 0 {
        return;
    }
    if area < 0 {
        core::mem::swap(&mut bx, &mut cx);
        core::mem::swap(&mut by, &mut cy);
        core::mem::swap(&mut x1, &mut x2);
        core::mem::swap(&mut y1, &mut y2);
        core::mem::swap(&mut u1, &mut u2);
        core::mem::swap(&mut v1, &mut v2);
        area = -area;
    }
    let identity = modulate == 0xffff_ffff;
    let alpha_only_mod = mr == 255 && mg == 255 && mb == 255;
    let (twf, thf) = (view.w as f32, view.h as f32);
    let (tw_max, th_max) = (view.w as i32 - 1, view.h as i32 - 1);
    let inv_area = 1.0f32 / area as f32;
    let narrow = area <= i32::MAX as i64;
    let gray = if target.is_gray() {
        gray_texture::Image::new(&view, handle, palette_hint, [mr, mg, mb, ma])
    } else {
        None
    };
    if narrow {
        let triangle = || {
            let rows = if TriangleRows32::can_use(
                x0, y0, x1, y1, x2, y2, min_x, max_x, min_y, max_y,
            ) {
                TexTriRows::Rows32(TriangleRows32::new(
                    (2 * x0, 2 * y0),
                    (2 * x1, 2 * y1),
                    (2 * x2, 2 * y2),
                    min_y,
                    min_x,
                    max_x,
                ))
            } else {
                TexTriRows::Rows64(TriangleRows::new(
                    (ax, ay),
                    (bx, by),
                    (cx, cy),
                    min_y,
                    min_x,
                    max_x,
                ))
            };
            TexTriangle {
                rows,
                min_x,
                max_x,
                min_y,
                max_y,
                u: [u0, u1, u2],
                v: [v0, v1, v2],
                inv_area,
                width: view.w,
                height: view.h,
            }
        };
        if let Some(image) = gray {
            image.triangle(target, stride, triangle());
            return;
        }
        if let Some(texels) = Texels::new(&view, handle, palette_hint) {
            let fixed_input = FixedTriInput {
                x0,
                y0,
                x1,
                y1,
                x2,
                y2,
                min_x,
                max_x,
                min_y,
                max_y,
                u: [u0, u1, u2],
                v: [v0, v1, v2],
                inv_area,
                width: view.w,
                height: view.h,
                mod_alpha: ma,
            };
            if target.fast() && view.linear {
                let drawn = match (texels, fast::fade(modulate)) {
                    (Texels::WhiteAlpha(mask), _) => {
                        fast::mask_tri(target, stride, &fixed_input, mask, [mr, mg, mb, ma])
                    }
                    (_, Some(alpha)) => fast::tex_tri(target, stride, &fixed_input, texels, alpha),
                    _ => false,
                };
                if drawn {
                    return;
                }
            }
            #[cfg(any(target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
            if !view.linear && alpha_only_mod {
                match texels {
                    Texels::Rgba4444(pixels) => {
                        if let Some(words) = aligned_words::<u16>(pixels) {
                            if tex_tri_nearest_rgba4444_rgb565_fixed16(
                                target,
                                stride,
                                &fixed_input,
                                words,
                            ) {
                                return;
                            }
                        }
                    }
                    Texels::Rgba8888(pixels) => {
                        if let Some(words) = aligned_words::<u32>(pixels) {
                            if tex_tri_nearest_rgba8888_rgb565_fixed16(
                                target,
                                stride,
                                &fixed_input,
                                words,
                            ) {
                                return;
                            }
                        }
                    }
                    Texels::Bgr565(pixels) if identity => {
                        if let Some(words) = aligned_words::<u16>(pixels) {
                            if tex_tri_nearest_565_rgb565_fixed16::<_, true>(
                                target,
                                stride,
                                &fixed_input,
                                words,
                            ) {
                                return;
                            }
                        }
                    }
                    Texels::Rgb565(pixels) if identity => {
                        if let Some(words) = aligned_words::<u16>(pixels) {
                            if tex_tri_nearest_565_rgb565_fixed16::<_, false>(
                                target,
                                stride,
                                &fixed_input,
                                words,
                            ) {
                                return;
                            }
                        }
                    }
                    _ => {}
                }
            }
            let triangle = triangle();
            let mod_opt = (!identity).then_some([mr, mg, mb, ma]);
            if let Texels::WhiteAlpha(alphas) = texels {
                let text = target.is_gray() && ui.is_glyph_texture(handle);
                if view.linear {
                    tex_tri_white_alpha_linear(target, stride, triangle, alphas, [mr, mg, mb, ma], text);
                } else {
                    tex_tri_white_alpha_nearest(target, stride, triangle, alphas, [mr, mg, mb, ma], text);
                }
                return;
            }
            if view.linear {
                with_rgba_fetch!(texels, mod_opt, fetch, post_mod => {
                    tex_tri_linear(target, stride, triangle, fetch, post_mod)
                });
            } else if let Texels::Indexed(pixels, palette) = texels {
                let mut lut = decode_clut_u32(palette);
                if let Some(m) = mod_opt {
                    for entry in &mut lut {
                        *entry = modulate_color(*entry, m);
                    }
                }
                tex_tri_nearest(target, stride, triangle, FetchIndexedLut(pixels, &lut), None);
            } else {
                if alpha_only_mod {
                    match texels {
                        Texels::Rgba4444(pixels) => {
                            if let Some(words) = aligned_words::<u16>(pixels) {
                                if let Some((row_ptr, row_stride)) =
                                    target.rgb565_rect_ptr(min_x, max_x, min_y, max_y, stride)
                                {
                                    tex_tri_nearest_rgba4444_rgb565(
                                        row_ptr, row_stride, triangle, words, ma,
                                    );
                                    return;
                                }
                            }
                        }
                        Texels::Bgr565(pixels) if identity => {
                            if let Some(words) = aligned_words::<u16>(pixels) {
                                if let Some((row_ptr, row_stride)) =
                                    target.rgb565_rect_ptr(min_x, max_x, min_y, max_y, stride)
                                {
                                    tex_tri_nearest_565_rgb565::<true>(
                                        row_ptr, row_stride, triangle, words,
                                    );
                                    return;
                                }
                            }
                        }
                        Texels::Rgb565(pixels) if identity => {
                            if let Some(words) = aligned_words::<u16>(pixels) {
                                if let Some((row_ptr, row_stride)) =
                                    target.rgb565_rect_ptr(min_x, max_x, min_y, max_y, stride)
                                {
                                    tex_tri_nearest_565_rgb565::<false>(
                                        row_ptr, row_stride, triangle, words,
                                    );
                                    return;
                                }
                            }
                        }
                        _ => {}
                    }
                }
                with_rgba_fetch!(texels, mod_opt, fetch, post_mod => {
                    tex_tri_nearest(target, stride, triangle, fetch, post_mod)
                });
            }
            return;
        }
    }
    // Coordinates can span more than the 32-bit triangle kernels accept.
    // Keep glyph coverage in the wide-coordinate path as well.
    let text = target.is_gray() && ui.is_glyph_texture(handle);
    for py in min_y..max_y {
        for (px, [w0, w1, w2]) in TriangleRow::new((ax, ay), (bx, by), (cx, cy), py, min_x, max_x) {
            let (f0, f1, f2) = if narrow {
                (
                    w0 as i32 as f32 * inv_area,
                    w1 as i32 as f32 * inv_area,
                    w2 as i32 as f32 * inv_area,
                )
            } else {
                (
                    w0 as f32 * inv_area,
                    w1 as f32 * inv_area,
                    w2 as f32 * inv_area,
                )
            };
            let u = u0 * f0 + u1 * f1 + u2 * f2;
            let v = v0 * f0 + v1 * f1 + v2 * f2;
            if let Some(image) = &gray {
                target.draw_gray(
                    (py * stride + px) as usize,
                    gray_texture::Row::GrayAlpha(&[image.sample(u, v)]),
                );
                continue;
            }
            let sample = if view.linear {
                sample_linear(&view, u, v)
            } else {
                let tx = ((u * twf) as i32).clamp(0, tw_max);
                let ty = ((v * thf) as i32).clamp(0, th_max);
                texel(&view, (ty * view.w as i32 + tx) as usize)
            };
            let Some((mut r, mut g, mut b, mut a)) = sample else {
                return;
            };
            if text {
                target.blend_text((py * stride + px) as usize, &[a as u8], mr, mg, mb, ma);
                continue;
            }
            if !identity {
                r = div255(r * mr);
                g = div255(g * mg);
                b = div255(b * mb);
                a = div255(a * ma);
            }
            target.blend((py * stride + px) as usize, r, g, b, a);
        }
    }
}

enum TexTriRows {
    Rows32(TriangleRows32),
    Rows64(TriangleRows),
}

impl TexTriRows {
    #[inline(always)]
    fn step32(&self) -> [i32; 3] {
        match self {
            Self::Rows32(r) => r.step,
            Self::Rows64(r) => r.step.map(|s| s as i32),
        }
    }

    #[inline(always)]
    fn next_row32(&mut self) -> TriangleRow32 {
        match self {
            Self::Rows32(r) => r.next_row(),
            Self::Rows64(r) => {
                let row = r.next_row();
                TriangleRow32 {
                    x: row.x,
                    end: row.end,
                    weights: row.weights.map(|w| w as i32),
                }
            }
        }
    }
}

pub(crate) struct TexTriangle {
    rows: TexTriRows,
    min_x: i32,
    max_x: i32,
    min_y: i32,
    max_y: i32,
    u: [f32; 3],
    v: [f32; 3],
    inv_area: f32,
    width: u32,
    height: u32,
}

impl TexTriangle {
    #[inline(always)]
    fn uv(&self, w: [i32; 3]) -> (f32, f32) {
        let f0 = w[0] as f32 * self.inv_area;
        let f1 = w[1] as f32 * self.inv_area;
        let f2 = w[2] as f32 * self.inv_area;
        let u = self.u[0] * f0 + self.u[1] * f1 + self.u[2] * f2;
        let v = self.v[0] * f0 + self.v[1] * f1 + self.v[2] * f2;
        (u, v)
    }

    #[inline(always)]
    fn draw<T: RenderTarget>(
        mut self,
        target: &mut T,
        stride: i32,
        post_mod: Option<[u32; 4]>,
        #[cfg(pocket_simd_linear)] linear_rgba8: Option<&[u8]>,
        sample: impl Fn(f32, f32) -> u32,
    ) {
        let step = self.rows.step32();
        if let Some((mut row_ptr, row_stride)) =
            target.rgb565_rect_ptr(self.min_x, self.max_x, self.min_y, self.max_y, stride)
        {
            #[cfg(target_pointer_width = "32")]
            {
                for _ in self.min_y..self.max_y {
                    let row = self.rows.next_row32();
                    let cur_row = row_ptr;
                    row_ptr = unsafe { row_ptr.add(row_stride) };
                    if row.x >= row.end {
                        continue;
                    }
                    let dst = unsafe {
                        core::slice::from_raw_parts_mut(
                            cur_row.add((row.x - self.min_x) as usize),
                            (row.end - row.x) as usize,
                        )
                    };
                    let mut w = row.weights;
                    if let Some(m) = post_mod {
                        for pixel in dst {
                            let (u, v) = self.uv(w);
                            w[0] = w[0].wrapping_add(step[0]);
                            w[1] = w[1].wrapping_add(step[1]);
                            w[2] = w[2].wrapping_add(step[2]);
                            rgb565::blend_texel(pixel, modulate_color(sample(u, v), m));
                        }
                    } else {
                        for pixel in dst {
                            let (u, v) = self.uv(w);
                            w[0] = w[0].wrapping_add(step[0]);
                            w[1] = w[1].wrapping_add(step[1]);
                            w[2] = w[2].wrapping_add(step[2]);
                            rgb565::blend_texel(pixel, sample(u, v));
                        }
                    }
                }
                return;
            }
            #[cfg(not(target_pointer_width = "32"))]
            {
                let mut colors = [0u32; SPAN];
                for _ in self.min_y..self.max_y {
                    let row = self.rows.next_row32();
                    let cur_row = row_ptr;
                    row_ptr = unsafe { row_ptr.add(row_stride) };
                    if row.x >= row.end {
                        continue;
                    }
                    let mut w = row.weights;
                    let mut px = row.x;
                    while px < row.end {
                        let count = ((row.end - px) as usize).min(SPAN);
                        if let Some(m) = post_mod {
                            for color in &mut colors[..count] {
                                let (u, v) = self.uv(w);
                                *color = modulate_color(sample(u, v), m);
                                w[0] = w[0].wrapping_add(step[0]);
                                w[1] = w[1].wrapping_add(step[1]);
                                w[2] = w[2].wrapping_add(step[2]);
                            }
                        } else {
                            for color in &mut colors[..count] {
                                let (u, v) = self.uv(w);
                                *color = sample(u, v);
                                w[0] = w[0].wrapping_add(step[0]);
                                w[1] = w[1].wrapping_add(step[1]);
                                w[2] = w[2].wrapping_add(step[2]);
                            }
                        }
                        let dst = unsafe {
                            core::slice::from_raw_parts_mut(
                                cur_row.add((px - self.min_x) as usize),
                                count,
                            )
                        };
                        blend_rgb565_span_native(dst, &colors[..count]);
                        px += count as i32;
                    }
                }
                return;
            }
        }
        let mut colors = [0u32; SPAN];
        for py in self.min_y..self.max_y {
            let row = self.rows.next_row32();
            if row.x >= row.end {
                continue;
            }
            let mut w = row.weights;
            let mut px = row.x;
            while px < row.end {
                let count = ((row.end - px) as usize).min(SPAN);
                #[cfg(pocket_simd_linear)]
                let done = if let Some(pixels) = linear_rgba8 {
                    // SAFETY: Texels::new checked the RGBA8 extent. The same
                    // triangle supplies the dimensions, row weights and step.
                    let n = unsafe {
                        span::linear::triangle(pixels, &self, w, step, &mut colors[..count])
                    };
                    for i in 0..3 {
                        w[i] = w[i].wrapping_add(step[i].wrapping_mul(n as i32));
                    }
                    if let Some(m) = post_mod {
                        modulate_span(&mut colors[..n], m);
                    }
                    n
                } else {
                    0
                };
                #[cfg(not(pocket_simd_linear))]
                let done = 0;
                if let Some(m) = post_mod {
                    for color in &mut colors[done..count] {
                        let (u, v) = self.uv(w);
                        *color = modulate_color(sample(u, v), m);
                        w[0] = w[0].wrapping_add(step[0]);
                        w[1] = w[1].wrapping_add(step[1]);
                        w[2] = w[2].wrapping_add(step[2]);
                    }
                } else {
                    for color in &mut colors[done..count] {
                        let (u, v) = self.uv(w);
                        *color = sample(u, v);
                        w[0] = w[0].wrapping_add(step[0]);
                        w[1] = w[1].wrapping_add(step[1]);
                        w[2] = w[2].wrapping_add(step[2]);
                    }
                }
                target.blend_span((py * stride + px) as usize, &colors[..count]);
                px += count as i32;
            }
        }
    }

    #[inline(always)]
    fn draw_coverage<T: RenderTarget>(
        self,
        target: &mut T,
        stride: i32,
        [mr, mg, mb, ma]: [u32; 4],
        text: bool,
        sample_alpha: impl Fn(f32, f32) -> u8,
    ) {
        self.draw_samples(stride, sample_alpha, |start, row| {
            if text {
                target.blend_text(start, row, mr, mg, mb, ma);
            } else {
                target.blend_coverage(start, row, mr, mg, mb, ma);
            }
        });
    }

    #[inline(always)]
    fn draw_samples<S: Copy + Default>(
        mut self,
        stride: i32,
        sample: impl Fn(f32, f32) -> S,
        mut blend: impl FnMut(usize, &[S]),
    ) {
        let step = self.rows.step32();
        let mut samples = [S::default(); SPAN];
        for py in self.min_y..self.max_y {
            let row = self.rows.next_row32();
            if row.x >= row.end {
                continue;
            }
            let mut w = row.weights;
            let mut px = row.x;
            while px < row.end {
                let count = ((row.end - px) as usize).min(SPAN);
                for pixel in &mut samples[..count] {
                    let (u, v) = self.uv(w);
                    *pixel = sample(u, v);
                    w[0] = w[0].wrapping_add(step[0]);
                    w[1] = w[1].wrapping_add(step[1]);
                    w[2] = w[2].wrapping_add(step[2]);
                }
                blend((py * stride + px) as usize, &samples[..count]);
                px += count as i32;
            }
        }
    }
}

/// Bit-exact `RGBA4444` -> `RGB565` conversion (identical to expanding each
/// 4-bit channel by `* 17` and packing 5-6-5) using the `0x0861` LSB
/// replication identity.
#[inline(always)]
pub(crate) const fn pack_rgba4444_to_rgb565(px16: u32) -> u16 {
    let r4 = px16 & 0xf;
    let g4 = (px16 >> 4) & 0xf;
    let b4 = (px16 >> 8) & 0xf;
    let top = (r4 << 12) | (g4 << 7) | (b4 << 1);
    (top | ((top >> 4) & 0x0861)) as u16
}

/// Fused single-pass nearest `RGBA4444` -> `RGB565` triangle loop (100%
/// bit-exact with the per-pixel `f32` barycentric oracle, zero intermediate
/// `RGBA8888` span buffer, direct `0x0861` 4444->565 conversion for opaque
/// texels).
fn tex_tri_nearest_rgba4444_rgb565(
    mut row_ptr: *mut u16,
    row_stride: usize,
    mut triangle: TexTriangle,
    words: &[u16],
    mod_alpha: u32,
) {
    let step = triangle.rows.step32();
    let (twf, thf) = (triangle.width as f32, triangle.height as f32);
    let (tw_max, th_max) = (triangle.width as i32 - 1, triangle.height as i32 - 1);
    let width = triangle.width as i32;
    let mut raw16 = [0u16; SPAN];
    for _ in triangle.min_y..triangle.max_y {
        let row = triangle.rows.next_row32();
        let cur_row = row_ptr;
        row_ptr = unsafe { row_ptr.add(row_stride) };
        if row.x >= row.end {
            continue;
        }
        let mut w = row.weights;
        let mut px = row.x;
        while px < row.end {
            let count = ((row.end - px) as usize).min(SPAN);
            let mut or_px = 0u16;
            let mut and_px = 0xffffu16;
            for slot in &mut raw16[..count] {
                let (u, v) = triangle.uv(w);
                w[0] = w[0].wrapping_add(step[0]);
                w[1] = w[1].wrapping_add(step[1]);
                w[2] = w[2].wrapping_add(step[2]);
                let tx = ((u * twf) as i32).clamp(0, tw_max);
                let ty = ((v * thf) as i32).clamp(0, th_max);
                let px16 = u16::from_le(words[(ty * width + tx) as usize]);
                *slot = px16;
                or_px |= px16;
                and_px &= px16;
            }
            if (or_px >> 12) != 0 {
                let dst = unsafe {
                    core::slice::from_raw_parts_mut(
                        cur_row.add((px - triangle.min_x) as usize),
                        count,
                    )
                };
                if mod_alpha >= 255 && (and_px >> 12) == 15 {
                    for (pixel, &px16) in dst.iter_mut().zip(&raw16[..count]) {
                        *pixel = pack_rgba4444_to_rgb565(px16 as u32);
                    }
                } else if mod_alpha >= 255 {
                    for (pixel, &px16) in dst.iter_mut().zip(&raw16[..count]) {
                        let p = px16 as u32;
                        *pixel = blend_rgb565_branchless(
                            *pixel,
                            (p & 0xf) * 17,
                            ((p >> 4) & 0xf) * 17,
                            ((p >> 8) & 0xf) * 17,
                            (p >> 12) * 17,
                        );
                    }
                } else {
                    for (pixel, &px16) in dst.iter_mut().zip(&raw16[..count]) {
                        let p = px16 as u32;
                        *pixel = blend_rgb565_branchless(
                            *pixel,
                            (p & 0xf) * 17,
                            ((p >> 4) & 0xf) * 17,
                            ((p >> 8) & 0xf) * 17,
                            div255((p >> 12) * 17 * mod_alpha),
                        );
                    }
                }
            }
            px += count as i32;
        }
    }
}

/// Fused single-pass nearest 16-bit 565 -> `RGB565` triangle loop (100%
/// bit-exact with the per-pixel `f32` barycentric oracle, direct copy or R/B
/// swap without `RGBA8888` unpack/repack).
fn tex_tri_nearest_565_rgb565<const SWAP_RB: bool>(
    mut row_ptr: *mut u16,
    row_stride: usize,
    mut triangle: TexTriangle,
    words: &[u16],
) {
    let step = triangle.rows.step32();
    let (twf, thf) = (triangle.width as f32, triangle.height as f32);
    let (tw_max, th_max) = (triangle.width as i32 - 1, triangle.height as i32 - 1);
    let width = triangle.width as i32;
    for _ in triangle.min_y..triangle.max_y {
        let row = triangle.rows.next_row32();
        let cur_row = row_ptr;
        row_ptr = unsafe { row_ptr.add(row_stride) };
        if row.x >= row.end {
            continue;
        }
        let dst = unsafe {
            core::slice::from_raw_parts_mut(
                cur_row.add((row.x - triangle.min_x) as usize),
                (row.end - row.x) as usize,
            )
        };
        let mut w = row.weights;
        for pixel in dst {
            let (u, v) = triangle.uv(w);
            w[0] = w[0].wrapping_add(step[0]);
            w[1] = w[1].wrapping_add(step[1]);
            w[2] = w[2].wrapping_add(step[2]);
            let tx = ((u * twf) as i32).clamp(0, tw_max);
            let ty = ((v * thf) as i32).clamp(0, th_max);
            let px16 = u16::from_le(words[(ty * width + tx) as usize]);
            *pixel = if SWAP_RB {
                bgr565_to_rgb565(px16)
            } else {
                px16
            };
        }
    }
}

pub(crate) struct FixedTriInput {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
    pub x2: i32,
    pub y2: i32,
    pub min_x: i32,
    pub max_x: i32,
    pub min_y: i32,
    pub max_y: i32,
    pub u: [f32; 3],
    pub v: [f32; 3],
    pub inv_area: f32,
    pub width: u32,
    pub height: u32,
    /// Read by the nearest kernels, which only 32-bit targets build.
    #[cfg_attr(
        not(any(
            test,
            target_arch = "xtensa",
            target_arch = "riscv32",
            target_arch = "arm"
        )),
        allow(dead_code)
    )]
    pub mod_alpha: u32,
}

struct FixedTriSetup {
    rows: TriangleRows32,
    u_row: i32,
    v_row: i32,
    du_dx: i32,
    dv_dx: i32,
    du_dy: i32,
    dv_dy: i32,
}

impl FixedTriSetup {
    #[inline]
    fn new(inp: &FixedTriInput) -> Option<Self> {
        if !TriangleRows32::can_use(
            inp.x0, inp.y0, inp.x1, inp.y1, inp.x2, inp.y2, inp.min_x, inp.max_x, inp.min_y,
            inp.max_y,
        ) {
            return None;
        }
        if inp.width > 16_384 || inp.height > 16_384 {
            return None;
        }
        let rows = TriangleRows32::new(
            (2 * inp.x0, 2 * inp.y0),
            (2 * inp.x1, 2 * inp.y1),
            (2 * inp.x2, 2 * inp.y2),
            inp.min_y,
            inp.min_x,
            inp.max_x,
        );
        let u_scale = inp.width as f32 * 65536.0 * inp.inv_area;
        let v_scale = inp.height as f32 * 65536.0 * inp.inv_area;
        let [u0, u1, u2] = inp.u;
        let [v0, v1, v2] = inp.v;
        let u_origin_f = (u0 * rows.weights[0] as f32
            + u1 * rows.weights[1] as f32
            + u2 * rows.weights[2] as f32)
            * u_scale;
        let v_origin_f = (v0 * rows.weights[0] as f32
            + v1 * rows.weights[1] as f32
            + v2 * rows.weights[2] as f32)
            * v_scale;
        let du_dx_f = (u0 * rows.step[0] as f32
            + u1 * rows.step[1] as f32
            + u2 * rows.step[2] as f32)
            * u_scale;
        let dv_dx_f = (v0 * rows.step[0] as f32
            + v1 * rows.step[1] as f32
            + v2 * rows.step[2] as f32)
            * v_scale;
        let du_dy_f = (u0 * rows.row_step[0] as f32
            + u1 * rows.row_step[1] as f32
            + u2 * rows.row_step[2] as f32)
            * u_scale;
        let dv_dy_f = (v0 * rows.row_step[0] as f32
            + v1 * rows.row_step[1] as f32
            + v2 * rows.row_step[2] as f32)
            * v_scale;
        let span_w = (inp.max_x - inp.min_x).max(1) as f32;
        let span_h = (inp.max_y - inp.min_y).max(1) as f32;
        let max_fp = (i32::MAX / 4) as f32;
        if !(u_origin_f.abs() < max_fp
            && v_origin_f.abs() < max_fp
            && du_dx_f.abs() * span_w < max_fp
            && dv_dx_f.abs() * span_w < max_fp
            && du_dy_f.abs() * span_h < max_fp
            && dv_dy_f.abs() * span_h < max_fp)
        {
            return None;
        }
        Some(Self {
            rows,
            u_row: u_origin_f as i32,
            v_row: v_origin_f as i32,
            du_dx: du_dx_f as i32,
            dv_dx: dv_dx_f as i32,
            du_dy: du_dy_f as i32,
            dv_dy: dv_dy_f as i32,
        })
    }
}

/// Fast 1-multiply 3-channel packed `RGB565` round-to-nearest alpha blend
/// (`a5` in `0..=32`). Expands `5-6-5` into `0_G6_00000_R5_000000_B5`
/// (`0x07e0_f81f`) so all three channels blend in one 32-bit multiply with
/// zero carry between lanes (`+ 0x0200_8010` adds half-ULP `16` per lane) and
/// zero function calls inside the pixel loop (unlocking Xtensa `loopnez`).
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[inline(always)]
const fn blend_rgb565_packed(dst: u16, src: u16, a5: u32) -> u16 {
    let d = ((dst as u32) | ((dst as u32) << 16)) & 0x07e0_f81f;
    let s = ((src as u32) | ((src as u32) << 16)) & 0x07e0_f81f;
    let inv = 32 - a5;
    let r = ((s
        .wrapping_mul(a5)
        .wrapping_add(d.wrapping_mul(inv))
        .wrapping_add(0x0200_8010))
        >> 5)
        & 0x07e0_f81f;
    (r | (r >> 16)) as u16
}

/// Convert two packed `RGBA4444` texels (`px0 | (px1 << 16)`) into two packed
/// `RGB565` pixels (`rgb0 | (rgb1 << 16)`) in parallel using 32-bit SWAR.
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[inline(always)]
pub(crate) const fn pack_two_rgba4444_to_rgb565_swar(pair: u32) -> u32 {
    let top = ((pair & 0x000f_000f) << 12)
        | ((pair & 0x00f0_00f0) << 3)
        | ((pair & 0x0f00_0f00) >> 7);
    top | ((top >> 4) & 0x0861_0861)
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[inline(always)]
unsafe fn shade_one_rgba4444_rgb565(p: *mut u16, px16: u32) {
    if px16 >= 0xf000 {
        unsafe {
            *p = pack_rgba4444_to_rgb565(px16);
        }
    } else if px16 >= 0x1000 {
        let a4 = px16 >> 12;
        let a5 = (a4 << 1) + (a4 >> 2);
        let src = pack_rgba4444_to_rgb565(px16);
        let dst_px = unsafe { *p };
        unsafe {
            *p = blend_rgb565_packed(dst_px, src, a5);
        }
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[repr(C)]
pub(crate) struct SpanStep16 {
    pub(crate) tex: *const u16,
    pub(crate) du_fp: i32,
    pub(crate) dv_fp: i32,
    pub(crate) w_shift: u32,
}

/// Constant-`ty` 1D leaf span rasterizer (`5` register arguments on Xtensa LX7)
/// with 4-byte alignment peel, 32-bit SWAR 2-pixel opaque store, and 2-pixel
/// transparent skip.
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[inline(never)]
pub(crate) unsafe fn raster_span_rgba4444_rgb565_row_inbounds(
    mut p: *mut u16,
    mut len: usize,
    tex_row: *const u16,
    mut u_fp: i32,
    du_fp: i32,
) {
    if len == 0 {
        return;
    }
    #[cfg(target_endian = "little")]
    {
        if ((p as usize) & 2) != 0 {
            let px0 = unsafe { *tex_row.add(((u_fp as u32) >> 16) as usize) } as u32;
            u_fp = u_fp.wrapping_add(du_fp);
            unsafe {
                shade_one_rgba4444_rgb565(p, px0);
                p = p.add(1);
            }
            len -= 1;
        }
        let pairs = len >> 1;
        let mut p32 = p.cast::<u32>();
        let du2 = du_fp.wrapping_shl(1);
        for _ in 0..pairs {
            let u1 = u_fp.wrapping_add(du_fp);
            let px0 = unsafe { *tex_row.add(((u_fp as u32) >> 16) as usize) } as u32;
            let px1 = unsafe { *tex_row.add(((u1 as u32) >> 16) as usize) } as u32;
            u_fp = u_fp.wrapping_add(du2);
            let pair = px0 | (px1 << 16);
            let alphas = pair & 0xf000_f000;
            if alphas == 0xf000_f000 {
                unsafe {
                    *p32 = pack_two_rgba4444_to_rgb565_swar(pair);
                }
            } else if alphas != 0 {
                let q = p32.cast::<u16>();
                unsafe {
                    shade_one_rgba4444_rgb565(q, px0);
                    shade_one_rgba4444_rgb565(q.add(1), px1);
                }
            }
            p32 = unsafe { p32.add(1) };
        }
        if (len & 1) != 0 {
            let px = unsafe { *tex_row.add(((u_fp as u32) >> 16) as usize) } as u32;
            unsafe {
                shade_one_rgba4444_rgb565(p32.cast::<u16>(), px);
            }
        }
    }
    #[cfg(not(target_endian = "little"))]
    {
        for _ in 0..len {
            let px16 = unsafe { u16::from_le(*tex_row.add(((u_fp as u32) >> 16) as usize)) } as u32;
            u_fp = u_fp.wrapping_add(du_fp);
            unsafe {
                shade_one_rgba4444_rgb565(p, px16);
                p = p.add(1);
            }
        }
    }
}

/// General 2D leaf span rasterizer for proven-in-bounds power-of-two
/// `RGBA4444` -> `RGB565` (`5` register arguments on Xtensa LX7, zero stack
/// spills) with 4-byte alignment peel, 32-bit SWAR 2-pixel opaque store, and
/// 2-pixel transparent skip.
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[inline(never)]
pub(crate) unsafe fn raster_span_rgba4444_rgb565_inbounds(
    mut p: *mut u16,
    mut len: usize,
    step: &SpanStep16,
    mut u_fp: i32,
    mut v_fp: i32,
) {
    if len == 0 {
        return;
    }
    let tex = step.tex;
    let du_fp = step.du_fp;
    let dv_fp = step.dv_fp;
    let w_shift = step.w_shift;
    #[cfg(target_endian = "little")]
    {
        if ((p as usize) & 2) != 0 {
            let idx0 = (((v_fp as u32) >> 16) << w_shift) | ((u_fp as u32) >> 16);
            u_fp = u_fp.wrapping_add(du_fp);
            v_fp = v_fp.wrapping_add(dv_fp);
            let px0 = unsafe { *tex.add(idx0 as usize) } as u32;
            unsafe {
                shade_one_rgba4444_rgb565(p, px0);
                p = p.add(1);
            }
            len -= 1;
        }
        let pairs = len >> 1;
        let mut p32 = p.cast::<u32>();
        let du2 = du_fp.wrapping_shl(1);
        let dv2 = dv_fp.wrapping_shl(1);
        for _ in 0..pairs {
            let idx0 = (((v_fp as u32) >> 16) << w_shift) | ((u_fp as u32) >> 16);
            let u1 = u_fp.wrapping_add(du_fp);
            let v1 = v_fp.wrapping_add(dv_fp);
            let idx1 = (((v1 as u32) >> 16) << w_shift) | ((u1 as u32) >> 16);
            u_fp = u_fp.wrapping_add(du2);
            v_fp = v_fp.wrapping_add(dv2);
            let px0 = unsafe { *tex.add(idx0 as usize) } as u32;
            let px1 = unsafe { *tex.add(idx1 as usize) } as u32;
            let pair = px0 | (px1 << 16);
            let alphas = pair & 0xf000_f000;
            if alphas == 0xf000_f000 {
                unsafe {
                    *p32 = pack_two_rgba4444_to_rgb565_swar(pair);
                }
            } else if alphas != 0 {
                let q = p32.cast::<u16>();
                unsafe {
                    shade_one_rgba4444_rgb565(q, px0);
                    shade_one_rgba4444_rgb565(q.add(1), px1);
                }
            }
            p32 = unsafe { p32.add(1) };
        }
        if (len & 1) != 0 {
            let idx = (((v_fp as u32) >> 16) << w_shift) | ((u_fp as u32) >> 16);
            let px = unsafe { *tex.add(idx as usize) } as u32;
            unsafe {
                shade_one_rgba4444_rgb565(p32.cast::<u16>(), px);
            }
        }
    }
    #[cfg(not(target_endian = "little"))]
    {
        for _ in 0..len {
            let tx = (u_fp as u32) >> 16;
            let ty = (v_fp as u32) >> 16;
            u_fp = u_fp.wrapping_add(du_fp);
            v_fp = v_fp.wrapping_add(dv_fp);
            let px16 = unsafe { u16::from_le(*tex.add(((ty << w_shift) | tx) as usize)) } as u32;
            unsafe {
                shade_one_rgba4444_rgb565(p, px16);
                p = p.add(1);
            }
        }
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn raster_span_rgba4444_rgb565_clamped(
    dst: &mut [u16],
    words: &[u16],
    width: i32,
    tw_max: i32,
    th_max: i32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
) {
    for pixel in dst.iter_mut() {
        let tx = (u_fp >> 16).clamp(0, tw_max);
        let ty = (v_fp >> 16).clamp(0, th_max);
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let px16 = u16::from_le(words[(ty * width + tx) as usize]) as u32;
        if px16 >= 0xf000 {
            *pixel = pack_rgba4444_to_rgb565(px16);
        } else if px16 >= 0x1000 {
            let a4 = px16 >> 12;
            let a5 = (a4 << 1) + (a4 >> 2);
            let src = pack_rgba4444_to_rgb565(px16);
            *pixel = blend_rgb565_packed(*pixel, src, a5);
        }
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
unsafe fn raster_span_rgba4444_rgb565_mod_alpha_inbounds(
    dst: *mut u16,
    len: usize,
    tex: *const u16,
    w_shift: u32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
    mod_alpha: u32,
) {
    let mut p = dst;
    for _ in 0..len {
        let tx = (u_fp as u32) >> 16;
        let ty = (v_fp as u32) >> 16;
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let px16 = unsafe { u16::from_le(*tex.add(((ty << w_shift) | tx) as usize)) } as u32;
        if px16 >= 0x1000 {
            let a8 = div255((px16 >> 12) * 17 * mod_alpha);
            let a5 = (a8 + 4) >> 3;
            if a5 > 0 {
                let src = pack_rgba4444_to_rgb565(px16);
                let dst_px = unsafe { *p };
                unsafe {
                    *p = blend_rgb565_packed(dst_px, src, a5);
                }
            }
        }
        p = unsafe { p.add(1) };
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
unsafe fn raster_span_rgba8888_rgb565_inbounds(
    dst: *mut u16,
    len: usize,
    tex: *const u32,
    w_shift: u32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
) {
    let mut p = dst;
    for _ in 0..len {
        let tx = (u_fp as u32) >> 16;
        let ty = (v_fp as u32) >> 16;
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let c = unsafe { u32::from_le(*tex.add(((ty << w_shift) | tx) as usize)) };
        if c >= 0xff00_0000 {
            unsafe {
                *p = pack_rgb565_abgr(c);
            }
        } else if c >= 0x0100_0000 {
            let a5 = ((c >> 24) + 4) >> 3;
            if a5 > 0 {
                let src = pack_rgb565_abgr(c);
                let dst_px = unsafe { *p };
                unsafe {
                    *p = blend_rgb565_packed(dst_px, src, a5);
                }
            }
        }
        p = unsafe { p.add(1) };
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
unsafe fn raster_span_rgba8888_rgb565_mod_alpha_inbounds(
    dst: *mut u16,
    len: usize,
    tex: *const u32,
    w_shift: u32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
    mod_alpha: u32,
) {
    let mut p = dst;
    for _ in 0..len {
        let tx = (u_fp as u32) >> 16;
        let ty = (v_fp as u32) >> 16;
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let c = unsafe { u32::from_le(*tex.add(((ty << w_shift) | tx) as usize)) };
        if c >= 0x0100_0000 {
            let a8 = div255((c >> 24) * mod_alpha);
            let a5 = (a8 + 4) >> 3;
            if a5 > 0 {
                let src = pack_rgb565_abgr(c);
                let dst_px = unsafe { *p };
                unsafe {
                    *p = blend_rgb565_packed(dst_px, src, a5);
                }
            }
        }
        p = unsafe { p.add(1) };
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn raster_span_rgba8888_rgb565_clamped(
    dst: &mut [u16],
    words: &[u32],
    width: i32,
    tw_max: i32,
    th_max: i32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
    mod_alpha: u32,
) {
    for pixel in dst.iter_mut() {
        let tx = (u_fp >> 16).clamp(0, tw_max);
        let ty = (v_fp >> 16).clamp(0, th_max);
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let c = u32::from_le(words[(ty * width + tx) as usize]);
        if c < 0x0100_0000 {
            continue;
        }
        if mod_alpha >= 255 && c >= 0xff00_0000 {
            *pixel = pack_rgb565_abgr(c);
        } else {
            let a8 = if mod_alpha >= 255 {
                c >> 24
            } else {
                div255((c >> 24) * mod_alpha)
            };
            let a5 = (a8 + 4) >> 3;
            if a5 > 0 {
                let src = pack_rgb565_abgr(c);
                *pixel = blend_rgb565_packed(*pixel, src, a5);
            }
        }
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
unsafe fn raster_span_565_rgb565_inbounds<const SWAP_RB: bool>(
    dst: *mut u16,
    len: usize,
    tex: *const u16,
    w_shift: u32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
) {
    let mut p = dst;
    for _ in 0..len {
        let tx = (u_fp as u32) >> 16;
        let ty = (v_fp as u32) >> 16;
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let px16 = unsafe { u16::from_le(*tex.add(((ty << w_shift) | tx) as usize)) };
        unsafe {
            *p = if SWAP_RB {
                bgr565_to_rgb565(px16)
            } else {
                px16
            };
            p = p.add(1);
        }
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn raster_span_565_rgb565_clamped<const SWAP_RB: bool>(
    dst: &mut [u16],
    words: &[u16],
    width: i32,
    tw_max: i32,
    th_max: i32,
    mut u_fp: i32,
    mut v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
) {
    for pixel in dst.iter_mut() {
        let tx = (u_fp >> 16).clamp(0, tw_max);
        let ty = (v_fp >> 16).clamp(0, th_max);
        u_fp = u_fp.wrapping_add(du_fp);
        v_fp = v_fp.wrapping_add(dv_fp);
        let px16 = u16::from_le(words[(ty * width + tx) as usize]);
        *pixel = if SWAP_RB {
            bgr565_to_rgb565(px16)
        } else {
            px16
        };
    }
}

#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
#[inline(always)]
fn span_uv_in_bounds(
    u_fp: i32,
    v_fp: i32,
    du_fp: i32,
    dv_fp: i32,
    span_len: usize,
    u_limit: i32,
    v_limit: i32,
) -> bool {
    let span_m1 = (span_len as i32) - 1;
    // `FixedTriSetup::new` proved `|u_origin| + |du_dx|*span_w + |du_dy|*span_h`
    // stays below `3 * (i32::MAX / 4)`, so `u_end`/`v_end` cannot wrap `i32`.
    let u_end = u_fp.wrapping_add(du_fp.wrapping_mul(span_m1));
    let v_end = v_fp.wrapping_add(dv_fp.wrapping_mul(span_m1));
    (u_fp as u32) < (u_limit as u32)
        && (u_end as u32) < (u_limit as u32)
        && (v_fp as u32) < (v_limit as u32)
        && (v_end as u32) < (v_limit as u32)
}

/// Pure-integer 16.16 fixed-point affine UV scanline stepper for `RGBA4444` ->
/// `RGB565` on 32-bit MCU targets (`xtensa` / `riscv32` / `arm`): zero floats,
/// zero `i64` arithmetic, and zero per-row bounds checks in the scanline loop.
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
pub(crate) fn tex_tri_nearest_rgba4444_rgb565_fixed16<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    inp: &FixedTriInput,
    words: &[u16],
) -> bool {
    let Some(mut setup) = FixedTriSetup::new(inp) else {
        return false;
    };
    let Some((mut row_ptr, row_stride)) =
        target.rgb565_rect_ptr(inp.min_x, inp.max_x, inp.min_y, inp.max_y, stride)
    else {
        return false;
    };
    let w_shift = inp.width.trailing_zeros();
    let pow2_ok = inp.width.is_power_of_two() && words.len() >= ((inp.height as usize) << w_shift);
    let u_limit = (inp.width as i32) << 16;
    let v_limit = (inp.height as i32) << 16;
    let width = inp.width as i32;
    let tw_max = width - 1;
    let th_max = inp.height as i32 - 1;
    let tex_ptr = words.as_ptr();
    let mod_alpha = inp.mod_alpha;
    let step = SpanStep16 {
        tex: tex_ptr,
        du_fp: setup.du_dx,
        dv_fp: setup.dv_dx,
        w_shift,
    };

    for _ in inp.min_y..inp.max_y {
        let (first, end) = setup.rows.next_span();
        let cur_row = row_ptr;
        row_ptr = unsafe { row_ptr.add(row_stride) };
        let u_row = setup.u_row;
        let v_row = setup.v_row;
        setup.u_row = u_row.wrapping_add(setup.du_dy);
        setup.v_row = v_row.wrapping_add(setup.dv_dy);
        if first >= end {
            continue;
        }
        let len = (end - first) as usize;
        let span_ptr = unsafe { cur_row.add(first as usize) };
        let u_fp = u_row.wrapping_add(setup.du_dx.wrapping_mul(first));
        let v_fp = v_row.wrapping_add(setup.dv_dx.wrapping_mul(first));
        let span_m1 = (len as i32) - 1;
        let u_end = u_fp.wrapping_add(setup.du_dx.wrapping_mul(span_m1));
        let v_end = v_fp.wrapping_add(setup.dv_dx.wrapping_mul(span_m1));
        if pow2_ok
            && (u_fp as u32) < (u_limit as u32)
            && (u_end as u32) < (u_limit as u32)
            && (v_fp as u32) < (v_limit as u32)
            && (v_end as u32) < (v_limit as u32)
        {
            if mod_alpha >= 255 {
                let ty0 = (v_fp as u32) >> 16;
                if ty0 == ((v_end as u32) >> 16) {
                    unsafe {
                        raster_span_rgba4444_rgb565_row_inbounds(
                            span_ptr,
                            len,
                            tex_ptr.add((ty0 << w_shift) as usize),
                            u_fp,
                            setup.du_dx,
                        );
                    }
                } else {
                    unsafe {
                        raster_span_rgba4444_rgb565_inbounds(span_ptr, len, &step, u_fp, v_fp);
                    }
                }
            } else {
                unsafe {
                    raster_span_rgba4444_rgb565_mod_alpha_inbounds(
                        span_ptr,
                        len,
                        tex_ptr,
                        w_shift,
                        u_fp,
                        v_fp,
                        setup.du_dx,
                        setup.dv_dx,
                        mod_alpha,
                    );
                }
            }
        } else {
            let dst = unsafe { core::slice::from_raw_parts_mut(span_ptr, len) };
            if mod_alpha >= 255 {
                raster_span_rgba4444_rgb565_clamped(
                    dst,
                    words,
                    width,
                    tw_max,
                    th_max,
                    u_fp,
                    v_fp,
                    setup.du_dx,
                    setup.dv_dx,
                );
            } else {
                let mut u = u_fp;
                let mut v = v_fp;
                for pixel in dst.iter_mut() {
                    let tx = (u >> 16).clamp(0, tw_max);
                    let ty = (v >> 16).clamp(0, th_max);
                    u = u.wrapping_add(setup.du_dx);
                    v = v.wrapping_add(setup.dv_dx);
                    let px16 = u16::from_le(words[(ty * width + tx) as usize]) as u32;
                    if px16 >= 0x1000 {
                        let a8 = div255((px16 >> 12) * 17 * mod_alpha);
                        let a5 = (a8 + 4) >> 3;
                        if a5 > 0 {
                            let src = pack_rgba4444_to_rgb565(px16);
                            *pixel = blend_rgb565_packed(*pixel, src, a5);
                        }
                    }
                }
            }
        }
    }
    true
}

/// Pure-integer 16.16 fixed-point affine UV scanline stepper for `RGBA8888` ->
/// `RGB565` on 32-bit MCU targets (`xtensa` / `riscv32` / `arm`).
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
pub(crate) fn tex_tri_nearest_rgba8888_rgb565_fixed16<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    inp: &FixedTriInput,
    words: &[u32],
) -> bool {
    let Some(mut setup) = FixedTriSetup::new(inp) else {
        return false;
    };
    let Some((mut row_ptr, row_stride)) =
        target.rgb565_rect_ptr(inp.min_x, inp.max_x, inp.min_y, inp.max_y, stride)
    else {
        return false;
    };
    let w_shift = inp.width.trailing_zeros();
    let pow2_ok = inp.width.is_power_of_two() && words.len() >= ((inp.height as usize) << w_shift);
    let u_limit = (inp.width as i32) << 16;
    let v_limit = (inp.height as i32) << 16;
    let width = inp.width as i32;
    let tw_max = width - 1;
    let th_max = inp.height as i32 - 1;
    let tex_ptr = words.as_ptr();
    let mod_alpha = inp.mod_alpha;

    for _ in inp.min_y..inp.max_y {
        let (first, end) = setup.rows.next_span();
        let cur_row = row_ptr;
        row_ptr = unsafe { row_ptr.add(row_stride) };
        let u_row = setup.u_row;
        let v_row = setup.v_row;
        setup.u_row = u_row.wrapping_add(setup.du_dy);
        setup.v_row = v_row.wrapping_add(setup.dv_dy);
        if first >= end {
            continue;
        }
        let len = (end - first) as usize;
        let span_ptr = unsafe { cur_row.add(first as usize) };
        let u_fp = u_row.wrapping_add(setup.du_dx.wrapping_mul(first));
        let v_fp = v_row.wrapping_add(setup.dv_dx.wrapping_mul(first));
        if pow2_ok
            && span_uv_in_bounds(
                u_fp,
                v_fp,
                setup.du_dx,
                setup.dv_dx,
                len,
                u_limit,
                v_limit,
            )
        {
            if mod_alpha >= 255 {
                unsafe {
                    raster_span_rgba8888_rgb565_inbounds(
                        span_ptr,
                        len,
                        tex_ptr,
                        w_shift,
                        u_fp,
                        v_fp,
                        setup.du_dx,
                        setup.dv_dx,
                    );
                }
            } else {
                unsafe {
                    raster_span_rgba8888_rgb565_mod_alpha_inbounds(
                        span_ptr,
                        len,
                        tex_ptr,
                        w_shift,
                        u_fp,
                        v_fp,
                        setup.du_dx,
                        setup.dv_dx,
                        mod_alpha,
                    );
                }
            }
        } else {
            let dst = unsafe { core::slice::from_raw_parts_mut(span_ptr, len) };
            raster_span_rgba8888_rgb565_clamped(
                dst,
                words,
                width,
                tw_max,
                th_max,
                u_fp,
                v_fp,
                setup.du_dx,
                setup.dv_dx,
                mod_alpha,
            );
        }
    }
    true
}

/// Pure-integer 16.16 fixed-point affine UV scanline stepper for opaque
/// 16-bit 565 -> `RGB565` on 32-bit MCU targets (`xtensa` / `riscv32` / `arm`).
#[cfg(any(test, target_arch = "xtensa", target_arch = "riscv32", target_arch = "arm"))]
pub(crate) fn tex_tri_nearest_565_rgb565_fixed16<T: RenderTarget, const SWAP_RB: bool>(
    target: &mut T,
    stride: i32,
    inp: &FixedTriInput,
    words: &[u16],
) -> bool {
    let Some(mut setup) = FixedTriSetup::new(inp) else {
        return false;
    };
    let Some((mut row_ptr, row_stride)) =
        target.rgb565_rect_ptr(inp.min_x, inp.max_x, inp.min_y, inp.max_y, stride)
    else {
        return false;
    };
    let w_shift = inp.width.trailing_zeros();
    let pow2_ok = inp.width.is_power_of_two() && words.len() >= ((inp.height as usize) << w_shift);
    let u_limit = (inp.width as i32) << 16;
    let v_limit = (inp.height as i32) << 16;
    let width = inp.width as i32;
    let tw_max = width - 1;
    let th_max = inp.height as i32 - 1;
    let tex_ptr = words.as_ptr();

    for _ in inp.min_y..inp.max_y {
        let (first, end) = setup.rows.next_span();
        let cur_row = row_ptr;
        row_ptr = unsafe { row_ptr.add(row_stride) };
        let u_row = setup.u_row;
        let v_row = setup.v_row;
        setup.u_row = u_row.wrapping_add(setup.du_dy);
        setup.v_row = v_row.wrapping_add(setup.dv_dy);
        if first >= end {
            continue;
        }
        let len = (end - first) as usize;
        let span_ptr = unsafe { cur_row.add(first as usize) };
        let u_fp = u_row.wrapping_add(setup.du_dx.wrapping_mul(first));
        let v_fp = v_row.wrapping_add(setup.dv_dx.wrapping_mul(first));
        if pow2_ok
            && span_uv_in_bounds(
                u_fp,
                v_fp,
                setup.du_dx,
                setup.dv_dx,
                len,
                u_limit,
                v_limit,
            )
        {
            unsafe {
                raster_span_565_rgb565_inbounds::<SWAP_RB>(
                    span_ptr,
                    len,
                    tex_ptr,
                    w_shift,
                    u_fp,
                    v_fp,
                    setup.du_dx,
                    setup.dv_dx,
                );
            }
        } else {
            let dst = unsafe { core::slice::from_raw_parts_mut(span_ptr, len) };
            raster_span_565_rgb565_clamped::<SWAP_RB>(
                dst,
                words,
                width,
                tw_max,
                th_max,
                u_fp,
                v_fp,
                setup.du_dx,
                setup.dv_dx,
            );
        }
    }
    true
}

#[cfg(test)]
pub(crate) fn tex_tri_nearest_psm5650_rgb565_fixed16<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    inp: &FixedTriInput,
    words: &[u16],
) -> bool {
    tex_tri_nearest_565_rgb565_fixed16::<T, true>(target, stride, inp, words)
}

pub(crate) fn tex_tri_nearest<T: RenderTarget, F: Fetch>(
    target: &mut T,
    stride: i32,
    triangle: TexTriangle,
    fetch: F,
    post_mod: Option<[u32; 4]>,
) {
    let (twf, thf) = (triangle.width as f32, triangle.height as f32);
    let (tw_max, th_max) = (triangle.width as i32 - 1, triangle.height as i32 - 1);
    let width = triangle.width as i32;
    triangle.draw(
        target,
        stride,
        post_mod,
        #[cfg(pocket_simd_linear)]
        None,
        #[inline(always)]
        |u, v| {
            let tx = ((u * twf) as i32).clamp(0, tw_max);
            let ty = ((v * thf) as i32).clamp(0, th_max);
            fetch.fetch((ty * width + tx) as usize)
        },
    );
}

fn tex_tri_linear<T: RenderTarget, F: Fetch>(
    target: &mut T,
    stride: i32,
    triangle: TexTriangle,
    fetch: F,
    post_mod: Option<[u32; 4]>,
) {
    let (width, height) = (triangle.width, triangle.height);
    let row = width as usize;
    triangle.draw(
        target,
        stride,
        post_mod,
        #[cfg(pocket_simd_linear)]
        fetch.rgba8(),
        #[inline(always)]
        |u, v| {
            let sample = linear_sample_unchecked(width, height, u, v);
            let r0 = sample.y0 as usize * row;
            let r1 = sample.y1 as usize * row;
            lerp_neighbours(
                fetch.fetch(r0 + sample.x0 as usize),
                fetch.fetch(r0 + sample.x1 as usize),
                fetch.fetch(r1 + sample.x0 as usize),
                fetch.fetch(r1 + sample.x1 as usize),
                sample.fx,
                sample.fy,
            )
        },
    );
}

fn tex_tri_white_alpha_nearest<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    triangle: TexTriangle,
    alphas: &[u8],
    modulate: [u32; 4],
    text: bool,
) {
    let (twf, thf) = (triangle.width as f32, triangle.height as f32);
    let (tw_max, th_max) = (triangle.width as i32 - 1, triangle.height as i32 - 1);
    let width = triangle.width as i32;
    triangle.draw_coverage(
        target,
        stride,
        modulate,
        text,
        #[inline(always)]
        |u, v| {
            let tx = ((u * twf) as i32).clamp(0, tw_max);
            let ty = ((v * thf) as i32).clamp(0, th_max);
            alphas[(ty * width + tx) as usize]
        },
    );
}

fn tex_tri_white_alpha_linear<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    triangle: TexTriangle,
    alphas: &[u8],
    modulate: [u32; 4],
    text: bool,
) {
    let (width, height) = (triangle.width, triangle.height);
    let row = width as usize;
    triangle.draw_coverage(
        target,
        stride,
        modulate,
        text,
        #[inline(always)]
        |u, v| {
            let s = linear_sample_unchecked(width, height, u, v);
            let r0 = s.y0 as usize * row;
            let r1 = s.y1 as usize * row;
            lerp_alpha_neighbours(
                alphas[r0 + s.x0 as usize],
                alphas[r0 + s.x1 as usize],
                alphas[r1 + s.x0 as usize],
                alphas[r1 + s.x1 as usize],
                s.fx,
                s.fy,
            )
        },
    );
}

// ---- TEX_QUAD: monomorphized textured rect + 1:1 & white-alpha fast paths ----

fn tex_quad<T: RenderTarget>(
    ui: &(impl RenderResources + ?Sized),
    target: &mut T,
    stride: i32,
    scale: i32,
    clip: Clip,
    p: &[u32],
    palette_hint: PaletteHint<'_>,
) {
    let handle = p[0] as i32;
    let (x, y) = xy(p[1], scale);
    let (w, h) = wh(p[2], scale);
    let u0 = f32::from_bits(p[3]);
    let v0 = f32::from_bits(p[4]);
    let u1 = f32::from_bits(p[5]);
    let v1 = f32::from_bits(p[6]);
    let modulate = p[7];
    if w <= 0 || h <= 0 {
        return;
    }
    let Some(view) = ui.texture(handle) else {
        return;
    };
    let c = clip.intersect(Clip {
        x0: x,
        y0: y,
        x1: x + w,
        y1: y + h,
    });
    if c.x0 >= c.x1 || c.y0 >= c.y1 {
        return;
    }
    let (mr, mg, mb, ma) = channels(modulate);
    if ma == 0 {
        return;
    }
    let identity = modulate == 0xffff_ffff;
    let (twf, thf) = (view.w as f32, view.h as f32);
    let (tw_max, th_max) = (view.w as i32 - 1, view.h as i32 - 1);
    let inv_w = 1.0f32 / w as f32;
    let inv_h = 1.0f32 / h as f32;

    let quad = TexQuad {
        clip: c,
        x,
        y,
        w,
        h,
        u0,
        v0,
        u1,
        v1,
        inv_w,
        inv_h,
        width: view.w,
        height: view.h,
    };
    if target.is_gray() {
        if let Some(image) = gray_texture::Image::new(&view, handle, palette_hint, [mr, mg, mb, ma])
        {
            image.quad(target, stride, &quad, ui.raster_revision());
            return;
        }
    }
    if let Some(texels) = Texels::new(&view, handle, palette_hint) {
        let mod_opt = (!identity).then_some([mr, mg, mb, ma]);
        if let Texels::WhiteAlpha(alphas) = texels {
            let text = target.is_gray() && ui.is_glyph_texture(handle);
            if view.linear {
                tex_quad_white_alpha_linear(target, stride, &quad, alphas, [mr, mg, mb, ma], text);
            } else {
                tex_quad_white_alpha_nearest(target, stride, &quad, alphas, [mr, mg, mb, ma], text);
            }
            return;
        }
        if let (Texels::Rgba8888(pixels), true) = (texels, identity) {
            if tex_quad_8888_unit(target, stride, &quad, pixels, view.linear) {
                return;
            }
        }
        if target.fast() {
            // The exact kernels below are the fastest for untinted nearest
            // texels that need no table.
            let copied = identity
                && !view.linear
                && !matches!(texels, Texels::Rgba4444(_) | Texels::Indexed(..));
            if let (Some(alpha), false) = (fast::fade(modulate), copied) {
                if fast::tex_quad(target, stride, &quad, texels, view.linear, alpha) {
                    return;
                }
            }
        }
        if view.linear {
            with_rgba_fetch!(texels, mod_opt, fetch, post_mod => {
                tex_quad_linear(target, stride, &quad, fetch, post_mod)
            });
        } else {
            match texels {
                Texels::Bgr565(pixels) if identity => {
                    tex_quad_nearest_565_identity::<_, true>(target, stride, &quad, pixels);
                }
                Texels::Rgb565(pixels) if identity => {
                    tex_quad_nearest_565_identity::<_, false>(target, stride, &quad, pixels);
                }
                Texels::Rgba8888(pixels) if identity => {
                    tex_quad_nearest_8888_identity(target, stride, &quad, pixels);
                }
                Texels::Indexed(pixels, palette) => {
                    let mut lut = decode_clut_u32(palette);
                    if let Some(m) = mod_opt {
                        for entry in &mut lut {
                            *entry = modulate_color(*entry, m);
                        }
                    }
                    tex_quad_nearest(target, stride, &quad, FetchIndexedLut(pixels, &lut), None);
                }
                _ => {
                    with_rgba_fetch!(texels, mod_opt, fetch, post_mod => {
                        tex_quad_nearest(target, stride, &quad, fetch, post_mod)
                    });
                }
            }
        }
        return;
    }

    for py in c.y0..c.y1 {
        let v = v0 + (v1 - v0) * ((py - y) as f32 + 0.5) * inv_h;
        let ty = ((v * thf) as i32).clamp(0, th_max);
        for px in c.x0..c.x1 {
            let u = u0 + (u1 - u0) * ((px - x) as f32 + 0.5) * inv_w;
            let sample = if view.linear {
                sample_linear(&view, u, v)
            } else {
                let tx = ((u * twf) as i32).clamp(0, tw_max);
                texel(&view, (ty * view.w as i32 + tx) as usize)
            };
            let Some((mut r, mut g, mut b, mut a)) = sample else {
                return;
            };
            if !identity {
                r = div255(r * mr);
                g = div255(g * mg);
                b = div255(b * mb);
                a = div255(a * ma);
            }
            target.blend((py * stride + px) as usize, r, g, b, a);
        }
    }
}

struct TexQuad {
    clip: Clip,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    u0: f32,
    v0: f32,
    u1: f32,
    v1: f32,
    inv_w: f32,
    inv_h: f32,
    width: u32,
    height: u32,
}

impl TexQuad {
    #[inline(always)]
    fn u(&self, px: i32) -> f32 {
        self.u0 + (self.u1 - self.u0) * ((px - self.x) as f32 + 0.5) * self.inv_w
    }

    #[inline(always)]
    fn v(&self, py: i32) -> f32 {
        self.v0 + (self.v1 - self.v0) * ((py - self.y) as f32 + 0.5) * self.inv_h
    }
}

/// One axis of a textured quad.
#[derive(Clone, Copy, PartialEq)]
struct Axis {
    from: f32,
    to: f32,
    size: i32,
    inverse: f32,
    extent: u32,
    linear: bool,
}

impl Axis {
    /// Texel of the first pixel when every one of the `size` pixels samples
    /// one whole texel and neighbours sample neighbours; `None` for any other
    /// mapping. `linear` tests bilinear sample positions.
    ///
    /// The positions are the ones the samplers compute: rounding can move a
    /// nominally whole position off its texel.
    fn unit_texel(self) -> Option<i32> {
        let extent_f = self.extent as f32;
        let step = (self.to - self.from) * extent_f - self.size as f32;
        if !(-0.5..=0.5).contains(&step) {
            return None;
        }
        let last = self.extent as i32 - 1;
        let texel = |pixel: i32| -> Option<i32> {
            let at = self.from + (self.to - self.from) * (pixel as f32 + 0.5) * self.inverse;
            if self.linear {
                let at = (at * extent_f * 256.0) as i32 - 128;
                let texel = (at >> 8).clamp(0, last);
                (at & 255 == 0 || texel == last).then_some(texel)
            } else {
                Some(((at * extent_f) as i32).clamp(0, last))
            }
        };
        let first = texel(0)?;
        (1..self.size)
            .all(|pixel| texel(pixel) == Some(first + pixel))
            .then_some(first)
    }
}

/// The texel at the first pixel of `quad.clip` when the quad draws one texel
/// per pixel.
fn unit_texel<T: RenderTarget>(target: &mut T, quad: &TexQuad, linear: bool) -> Option<(i32, i32)> {
    let axes = [
        Axis {
            from: quad.u0,
            to: quad.u1,
            size: quad.w,
            inverse: quad.inv_w,
            extent: quad.width,
            linear,
        },
        Axis {
            from: quad.v0,
            to: quad.v1,
            size: quad.h,
            inverse: quad.inv_h,
            extent: quad.height,
            linear,
        },
    ];
    let mut shading = target.shading();
    let [x, y] = axes.map(|axis| {
        let Some(shading) = shading.as_deref_mut() else {
            return axis.unit_texel();
        };
        let slot = (axis.size as u32 ^ (axis.from.to_bits() >> 20)) as usize % shading.unit_axes.len();
        match shading.unit_axes[slot] {
            Some((known, texel)) if known == axis => texel,
            _ => {
                let texel = axis.unit_texel();
                shading.unit_axes[slot] = Some((axis, texel));
                texel
            }
        }
    });
    Some((x? + quad.clip.x0 - quad.x, y? + quad.clip.y0 - quad.y))
}

#[inline]
fn is_unit_step_i32(xs: &[i32]) -> bool {
    let mut i = 1usize;
    while i < xs.len() {
        if xs[i] != xs[i - 1] + 1 {
            return false;
        }
        i += 1;
    }
    true
}

fn tex_quad_nearest_565_identity<T: RenderTarget, const SWAP_RB: bool>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    pixels: &[u8],
) {
    let c = quad.clip;
    let (twf, thf) = (quad.width as f32, quad.height as f32);
    let (tw_max, th_max) = (quad.width as i32 - 1, quad.height as i32 - 1);
    let width = quad.width as usize;
    // Full-row 1:1 fast path when the quad covers the whole texture horizontally
    // with unit UV bounds.
    let unit_x = quad.u0 == 0.0
        && quad.u1 == 1.0
        && quad.w == quad.width as i32
        && quad.width <= 65536;
    if unit_x {
        let unit_y = quad.v0 == 0.0
            && quad.v1 == 1.0
            && quad.h == quad.height as i32
            && quad.height <= 65536;
        let row_len = (c.x1 - c.x0) as usize;
        let sx = (c.x0 - quad.x) as usize;
        for py in c.y0..c.y1 {
            let ty = if unit_y {
                (py - quad.y) as usize
            } else {
                ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize
            };
            let byte_off = (ty * width + sx) * 2;
            let start = (py * stride + c.x0) as usize;
            let src = &pixels[byte_off..byte_off + row_len * 2];
            if SWAP_RB {
                target.blit_psm5650(start, src, row_len);
            } else {
                target.blit_rgb565(start, src, row_len);
            }
        }
        return;
    }
    let mut columns = [0i32; SPAN];
    let mut colors = [0u32; SPAN];
    let fetch_words = aligned_words::<u16>(pixels);
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        for (index, tx) in columns[..count].iter_mut().enumerate() {
            *tx = ((quad.u(band + index as i32) * twf) as i32).clamp(0, tw_max);
        }
        if is_unit_step_i32(&columns[..count]) {
            let tx0 = columns[0] as usize;
            for py in c.y0..c.y1 {
                let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                let byte_off = (ty * width + tx0) * 2;
                let start = (py * stride + band) as usize;
                let src = &pixels[byte_off..byte_off + count * 2];
                if SWAP_RB {
                    target.blit_psm5650(start, src, count);
                } else {
                    target.blit_rgb565(start, src, count);
                }
            }
        } else if let Some(words) = fetch_words {
            for py in c.y0..c.y1 {
                let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                let row = ty * width;
                let start = (py * stride + band) as usize;
                if let Some(dst) = target.rgb565_span(start, count) {
                    if SWAP_RB {
                        for (pixel, &tx) in dst.iter_mut().zip(&columns[..count]) {
                            *pixel =
                                bgr565_to_rgb565(u16::from_le(words[row + tx as usize])).to_le();
                        }
                    } else {
                        for (pixel, &tx) in dst.iter_mut().zip(&columns[..count]) {
                            *pixel = words[row + tx as usize];
                        }
                    }
                    continue;
                }
                if SWAP_RB {
                    let fetch = FetchBgr565Words(words);
                    for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                        *color = fetch.fetch(row + tx as usize);
                    }
                } else {
                    let fetch = FetchRgb565Words(words);
                    for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                        *color = fetch.fetch(row + tx as usize);
                    }
                }
                target.blend_span(start, &colors[..count]);
            }
        } else {
            for py in c.y0..c.y1 {
                let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                let row = ty * width;
                if SWAP_RB {
                    let fetch = FetchBgr565Bytes(pixels);
                    for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                        *color = fetch.fetch(row + tx as usize);
                    }
                } else {
                    let fetch = FetchRgb565Bytes(pixels);
                    for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                        *color = fetch.fetch(row + tx as usize);
                    }
                }
                target.blend_span((py * stride + band) as usize, &colors[..count]);
            }
        }
        band += count as i32;
    }
}

/// Draw RGBA8888 texels when the quad draws one texel per pixel.
fn tex_quad_8888_unit<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    pixels: &[u8],
    linear: bool,
) -> bool {
    let Some((tx, ty)) = unit_texel(target, quad, linear) else {
        return false;
    };
    let c = quad.clip;
    let width = quad.width as usize;
    let count = (c.x1 - c.x0) as usize;
    let mut from = (ty as usize * width + tx as usize) * 4;
    for py in c.y0..c.y1 {
        target.blit_psm8888((py * stride + c.x0) as usize, &pixels[from..from + count * 4], count);
        from += width * 4;
    }
    true
}

fn tex_quad_nearest_8888_identity<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    pixels: &[u8],
) {
    let c = quad.clip;
    let (twf, thf) = (quad.width as f32, quad.height as f32);
    let (tw_max, th_max) = (quad.width as i32 - 1, quad.height as i32 - 1);
    let width = quad.width as usize;
    let mut columns = [0i32; SPAN];
    let mut colors = [0u32; SPAN];
    let fetch_words = aligned_words::<u32>(pixels);
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        for (index, tx) in columns[..count].iter_mut().enumerate() {
            *tx = ((quad.u(band + index as i32) * twf) as i32).clamp(0, tw_max);
        }
        let contiguous = is_unit_step_i32(&columns[..count]);
        #[cfg(pocket_simd_blend)]
        if !contiguous && c.y1 - c.y0 >= 4 {
            if let Some(plan) = span::Nearest::new(width, &columns[..count]) {
                let texels = pixels.as_chunks::<4>().0;
                for py in c.y0..c.y1 {
                    let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                    let row = &texels[ty * width..][..width];
                    let done = plan.gather(row, &mut colors[..count]);
                    for (color, &x) in colors[done..count].iter_mut().zip(&columns[done..count]) {
                        *color = u32::from_le_bytes(row[x as usize]);
                    }
                    target.blend_span((py * stride + band) as usize, &colors[..count]);
                }
                band += count as i32;
                continue;
            }
        }
        if contiguous {
            let tx0 = columns[0] as usize;
            for py in c.y0..c.y1 {
                let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                let byte_off = (ty * width + tx0) * 4;
                target.blit_psm8888(
                    (py * stride + band) as usize,
                    &pixels[byte_off..byte_off + count * 4],
                    count,
                );
            }
        } else if let Some(words) = fetch_words {
            let fetch = FetchRgba8888Words(words);
            for py in c.y0..c.y1 {
                let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                let row = ty * width;
                for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                    *color = fetch.fetch(row + tx as usize);
                }
                target.blend_span((py * stride + band) as usize, &colors[..count]);
            }
        } else {
            let fetch = FetchRgba8888Bytes(pixels);
            for py in c.y0..c.y1 {
                let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
                let row = ty * width;
                for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                    *color = fetch.fetch(row + tx as usize);
                }
                target.blend_span((py * stride + band) as usize, &colors[..count]);
            }
        }
        band += count as i32;
    }
}

fn tex_quad_nearest<T: RenderTarget, F: Fetch>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    fetch: F,
    post_mod: Option<[u32; 4]>,
) {
    let c = quad.clip;
    let (twf, thf) = (quad.width as f32, quad.height as f32);
    let (tw_max, th_max) = (quad.width as i32 - 1, quad.height as i32 - 1);
    let width = quad.width as i32;
    let packed = if post_mod.is_none() {
        fetch.packed_565()
    } else {
        None
    };
    // Full-row 1:1 fast path when the quad covers the whole texture with unit
    // UV bounds and writes directly into an aligned RGB565 surface.
    if let Some(packed) = packed {
        let unit_x = quad.u0 == 0.0
            && quad.u1 == 1.0
            && quad.w == width
            && quad.width <= 65536;
        if unit_x {
            let unit_y = quad.v0 == 0.0
                && quad.v1 == 1.0
                && quad.h == quad.height as i32
                && quad.height <= 65536;
            let row_len = (c.x1 - c.x0) as usize;
            let sx = (c.x0 - quad.x) as usize;
            let first_start = (c.y0 * stride + c.x0) as usize;
            if target.rgb565_span(first_start, row_len).is_some() {
                for py in c.y0..c.y1 {
                    let ty = if unit_y {
                        py - quad.y
                    } else {
                        ((quad.v(py) * thf) as i32).clamp(0, th_max)
                    };
                    let src_start = (ty * width) as usize + sx;
                    let start = (py * stride + c.x0) as usize;
                    if let Some(dst) = target.rgb565_span(start, row_len) {
                        match packed {
                            Packed565::Rgb565(src) => {
                                dst.copy_from_slice(&src[src_start..src_start + row_len]);
                            }
                            Packed565::Bgr565(src) => {
                                copy_bgr565_words(&src[src_start..src_start + row_len], dst);
                            }
                        }
                        continue;
                    }
                    // Unaligned row (e.g. odd byte stride): fall back per row.
                    let mut band = c.x0;
                    let mut colors = [0u32; SPAN];
                    while band < c.x1 {
                        let count = ((c.x1 - band) as usize).min(SPAN);
                        let bx = (band - quad.x) as usize;
                        for (i, color) in colors[..count].iter_mut().enumerate() {
                            *color = fetch.fetch((ty * width) as usize + bx + i);
                        }
                        target.blend_span((py * stride + band) as usize, &colors[..count]);
                        band += count as i32;
                    }
                }
                return;
            }
        }
    }
    let mut columns = [0i32; SPAN];
    let mut colors = [0u32; SPAN];
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        for (index, tx) in columns[..count].iter_mut().enumerate() {
            let u = quad.u(band + index as i32);
            *tx = ((u * twf) as i32).clamp(0, tw_max);
        }
        let unit_step = is_unit_step_i32(&columns[..count]);
        let tx0 = columns[0] as usize;
        #[cfg(pocket_simd_modulate)]
        let (post_mod, batch_mod) = if count >= span::MIN_MODULATE {
            (None, post_mod)
        } else {
            (post_mod, None)
        };
        for py in c.y0..c.y1 {
            let v = quad.v(py);
            let ty = ((v * thf) as i32).clamp(0, th_max);
            let row = ty * width;
            let start = (py * stride + band) as usize;
            // A nearest, untinted 565 texel is opaque. Copy RGB565 directly or
            // swap BGR565 red and blue fields, preserving exact sample positions.
            if let Some(packed) = packed {
                if let Some(dst) = target.rgb565_span(start, count) {
                    if unit_step {
                        let src_start = row as usize + tx0;
                        match packed {
                            Packed565::Rgb565(src) => {
                                dst.copy_from_slice(&src[src_start..src_start + count]);
                            }
                            Packed565::Bgr565(src) => {
                                copy_bgr565_words(&src[src_start..src_start + count], dst);
                            }
                        }
                    } else {
                        match packed {
                            Packed565::Rgb565(src) => {
                                for (pixel, &tx) in dst.iter_mut().zip(&columns[..count]) {
                                    *pixel = src[(row + tx) as usize];
                                }
                            }
                            Packed565::Bgr565(src) => {
                                for (pixel, &tx) in dst.iter_mut().zip(&columns[..count]) {
                                    *pixel = swap_rb565(src[(row + tx) as usize]);
                                }
                            }
                        }
                    }
                    continue;
                }
            }
            if unit_step {
                let base = row as usize + tx0;
                #[cfg(pocket_simd_modulate)]
                if let (Some(m), Some(pixels)) = (batch_mod, fetch.rgba8()) {
                    // Load contiguous texels directly into the modulation kernel.
                    let src = &pixels[base * 4..];
                    let done = span::modulate_prefix(&mut colors[..count], Some(src), m);
                    for (i, color) in colors[done..count].iter_mut().enumerate() {
                        *color = modulate_color(fetch.fetch(base + done + i), m);
                    }
                    target.blend_span(start, &colors[..count]);
                    continue;
                }
                if let Some(m) = post_mod {
                    for (i, color) in colors[..count].iter_mut().enumerate() {
                        *color = modulate_color(fetch.fetch(base + i), m);
                    }
                } else {
                    for (i, color) in colors[..count].iter_mut().enumerate() {
                        *color = fetch.fetch(base + i);
                    }
                }
            } else if let Some(m) = post_mod {
                for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                    *color = modulate_color(fetch.fetch((row + tx) as usize), m);
                }
            } else {
                for (color, &tx) in colors[..count].iter_mut().zip(&columns[..count]) {
                    *color = fetch.fetch((row + tx) as usize);
                }
            }
            #[cfg(pocket_simd_modulate)]
            if let Some(m) = batch_mod {
                modulate_span(&mut colors[..count], m);
            }
            target.blend_span(start, &colors[..count]);
        }
        band += count as i32;
    }
}

/// `c0` and `c1` mixed per channel, `f / 256` of the way, rounded down.
#[inline(always)]
fn lerp_texels(c0: u32, c1: u32, f: u32) -> u32 {
    const LANES: u32 = 0x00ff_00ff;
    if c0 == c1 {
        return c0;
    }
    let inverse = 256 - f;
    let rb = (((c0 & LANES) * inverse + (c1 & LANES) * f) >> 8) & LANES;
    let ga = (((c0 >> 8) & LANES) * inverse + ((c1 >> 8) & LANES) * f) & !LANES;
    rb | ga
}

/// Bilinear texels, mixed along the row first. A magnified texel row serves
/// several pixel rows, so the last two mixed rows are kept.
fn tex_quad_linear<T: RenderTarget, F: Fetch>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    fetch: F,
    post_mod: Option<[u32; 4]>,
) {
    let c = quad.clip;
    let (tw_max, th_max) = (quad.width as i32 - 1, quad.height as i32 - 1);
    let width = quad.width as usize;
    let twf = quad.width as f32;
    let thf = quad.height as f32;
    let mut columns = Scratch::new();
    let mut colors = Scratch::new();
    // Keep the mixed-row cache for magnification. At one or more source
    // rows per output row, RGBA8 can filter both axes in a single pass.
    #[cfg(pocket_simd_linear)]
    let direct = fetch
        .rgba8()
        .filter(|_| (quad.v1 - quad.v0).abs() * thf >= quad.h as f32);
    // The mixed rows by the low bit of the texel row, and which rows they are.
    let mut mixed = [const { Scratch::<u32>::new() }; 2];
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        #[cfg(pocket_simd_linear)]
        let direct = direct.filter(|_| count >= span::linear::MIN_QUAD);
        #[cfg(pocket_simd_linear)]
        let mut interior = width <= 65536;
        let columns = columns.fill(count, |index| {
            let u = quad.u(band + index as i32);
            let uf = (u * twf * 256.0) as i32 - 128;
            let x0 = (uf >> 8).clamp(0, tw_max);
            #[cfg(pocket_simd_linear)]
            {
                interior &= x0 < tw_max;
            }
            span::LinearColumn {
                x0: x0 as u16,
                x1: (x0 + 1).min(tw_max) as u16,
                fx: (uf & 255) as u16,
            }
        });
        let mut held = [-1i32; 2];
        for py in c.y0..c.y1 {
            let v = quad.v(py);
            let vf = (v * thf * 256.0) as i32 - 128;
            let y0 = (vf >> 8).clamp(0, th_max);
            let y1 = (y0 + 1).min(th_max);
            let fy = if y0 == y1 { 0 } else { (vf & 255) as u32 };
            let start = (py * stride + band) as usize;
            #[cfg(pocket_simd_linear)]
            if let Some(pixels) = direct {
                // SAFETY: Texels::new checked the RGBA8 extent. Both rows and
                // all columns are clamped. Interior columns are adjacent and
                // the band has at least MIN_QUAD pixels.
                let sampled = unsafe {
                    span::linear::quad(
                        pixels, y0 as usize * width, y1 as usize * width, columns, fy,
                        &mut colors, interior,
                    )
                };
                if let Some(modulate) = post_mod {
                    modulate_span(sampled, modulate);
                }
                target.blend_span(start, sampled);
                continue;
            }
            for y in y0..=if fy == 0 { y0 } else { y1 } {
                let slot = (y & 1) as usize;
                if held[slot] != y {
                    held[slot] = y;
                    let row = y as usize * width;
                    mixed[slot].fill(count, |index| {
                        let span::LinearColumn { x0, x1, fx } = columns[index];
                        lerp_texels(
                            fetch.fetch(row + x0 as usize),
                            fetch.fetch(row + x1 as usize),
                            u32::from(fx),
                        )
                    });
                }
            }
            // SAFETY: `held` names the rows filled with `count` texels.
            let top = unsafe { mixed[(y0 & 1) as usize].filled(count) };
            if fy == 0 && post_mod.is_none() {
                target.blend_span(start, top);
                continue;
            }
            let colors = if fy == 0 {
                colors.fill(count, |index| top[index])
            } else {
                // SAFETY: as above; `y1` is `y0 + 1` in the other slot.
                let bottom = unsafe { mixed[(y1 & 1) as usize].filled(count) };
                if post_mod.is_none() {
                    if let Some(pixels) = target.rgb565_span(start, count) {
                        rgb565::blit_between(pixels, top, bottom, fy);
                        continue;
                    }
                }
                colors.fill(count, |index| lerp_texels(top[index], bottom[index], fy))
            };
            if let Some(modulate) = post_mod {
                modulate_span(colors, modulate);
            }
            target.blend_span(start, colors);
        }
        band += count as i32;
    }
}

/// Blend `alphas` as coverage when the quad draws one texel per pixel.
fn tex_quad_white_alpha_unit<T: RenderTarget>(
    sink: &mut CoverageSink<'_, T>,
    quad: &TexQuad,
    alphas: &[u8],
    linear: bool,
) -> bool {
    let Some((tx, ty)) = unit_texel(sink.target, quad, linear) else {
        return false;
    };
    let c = quad.clip;
    let width = quad.width as usize;
    let first = ty as usize * width + tx as usize;
    sink.rect(
        c.x0,
        c.y0,
        (c.x1 - c.x0) as usize,
        (c.y1 - c.y0) as usize,
        &alphas[first..],
        width,
    );
    true
}

fn tex_quad_white_alpha_nearest<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    alphas: &[u8],
    color: [u32; 4],
    text: bool,
) {
    let c = quad.clip;
    let mut sink = CoverageSink::new(target, stride, c, color);
    sink.text = text;
    if tex_quad_white_alpha_unit(&mut sink, quad, alphas, false) {
        return;
    }
    let (twf, thf) = (quad.width as f32, quad.height as f32);
    let (tw_max, th_max) = (quad.width as i32 - 1, quad.height as i32 - 1);
    let width = quad.width as usize;
    let mut columns = Scratch::<i32>::new();
    let mut covs = Scratch::<u8>::new();
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        let columns = columns.fill(count, |index| {
            ((quad.u(band + index as i32) * twf) as i32).clamp(0, tw_max)
        });
        for py in c.y0..c.y1 {
            let ty = ((quad.v(py) * thf) as i32).clamp(0, th_max) as usize;
            let row = &alphas[ty * width..(ty + 1) * width];
            let covs = covs.fill(count, |index| row[columns[index] as usize]);
            sink.rect(band, py, count, 1, covs, count);
        }
        band += count as i32;
    }
}

fn tex_quad_white_alpha_linear<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    alphas: &[u8],
    color: [u32; 4],
    text: bool,
) {
    let c = quad.clip;
    let mut sink = CoverageSink::new(target, stride, c, color);
    sink.text = text;
    if tex_quad_white_alpha_unit(&mut sink, quad, alphas, true) {
        return;
    }
    let (tw_max, th_max) = (quad.width as i32 - 1, quad.height as i32 - 1);
    let width = quad.width as usize;
    let twf = quad.width as f32;
    let thf = quad.height as f32;
    let mut columns = Scratch::<(u16, u16, u16)>::new();
    let mut covs = Scratch::<u8>::new();
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        let columns = columns.fill(count, |index| {
            let u = quad.u(band + index as i32);
            let uf = (u * twf * 256.0) as i32 - 128;
            let x0 = (uf >> 8).clamp(0, tw_max);
            (x0 as u16, (x0 + 1).min(tw_max) as u16, (uf & 255) as u16)
        });
        for py in c.y0..c.y1 {
            let v = quad.v(py);
            let vf = (v * thf * 256.0) as i32 - 128;
            let y0 = (vf >> 8).clamp(0, th_max);
            let y1 = (y0 + 1).min(th_max);
            let fy = (vf & 255) as u32;
            let row0 = &alphas[y0 as usize * width..][..width];
            let covs = if fy == 0 || y0 == y1 {
                covs.fill(count, |index| {
                    let (x0, x1, fx) = columns[index];
                    let a0 = row0[x0 as usize];
                    let a1 = row0[x1 as usize];
                    if a0 == a1 {
                        a0
                    } else {
                        let fx = fx as u32;
                        (((a0 as u32) * (256 - fx) + (a1 as u32) * fx) >> 8) as u8
                    }
                })
            } else {
                let row1 = &alphas[y1 as usize * width..][..width];
                covs.fill(count, |index| {
                    let (x0, x1, fx) = columns[index];
                    let (x0, x1) = (x0 as usize, x1 as usize);
                    let (a00, a01) = (row0[x0], row0[x1]);
                    let (a10, a11) = (row1[x0], row1[x1]);
                    if a00 == a01 && a00 == a10 && a00 == a11 {
                        a00
                    } else {
                        lerp_alpha_neighbours(a00, a01, a10, a11, fx as u32, fy)
                    }
                })
            };
            sink.rect(band, py, count, 1, covs, count);
        }
        band += count as i32;
    }
}
