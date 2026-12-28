//! Targets of one luminance channel, for panels that show no color.
//!
//! A source color becomes luminance before it is blended, so the target needs
//! no color of its own. Content of equal channels gets the bytes that one
//! channel of an RGBA8888 target gets.

use super::{
    aligned_words_mut, channels, div255, expand_psm5650, expand_rgb565, Clip, RenderTarget,
};
use pocket_drivers::{GrayBlit, GrayBlitter, PixelClass, PixelFormat};

/// BT.709 luminance of gamma-encoded channels. The weights add up to 256, so
/// a color of equal channels keeps its value.
#[inline(always)]
pub(crate) const fn luma(r: u32, g: u32, b: u32) -> u32 {
    (54 * r + 183 * g + 19 * b + 128) >> 8
}

/// Coverage from which a glyph pixel belongs to the stroke, and opacity from
/// which a color decides the class of a pixel.
const HALF: u32 = 128;

/// The least difference, scaled by the text's alpha, between text and the
/// pixel below it for the text to count as ink.
const MIN_INK_CONTRAST: u32 = 32;

/// `Gray8` pixels, or `Gray8Class` pixels with `CLASS`.
pub(crate) struct GrayTarget<'a, const CLASS: bool> {
    pub bytes: &'a mut [u8],
    /// The owner of `bytes`, when it draws luminance textures itself.
    pub blitter: Option<&'a mut dyn GrayBlitter>,
}

/// Blend luminance `y` over a pixel.
#[inline(always)]
fn mix(pixel: &mut [u8], y: u32, a: u32) {
    pixel[0] = div255(y * a + pixel[0] as u32 * (255 - a)) as u8;
}

impl<const CLASS: bool> GrayTarget<'_, CLASS> {
    const BYTES: usize = 1 + CLASS as usize;

    #[inline(always)]
    fn pixels(&mut self, start: usize, len: usize) -> core::slice::ChunksExactMut<'_, u8> {
        self.bytes[start * Self::BYTES..(start + len) * Self::BYTES].chunks_exact_mut(Self::BYTES)
    }

    #[inline(always)]
    fn classify(pixel: &mut [u8], class: PixelClass) {
        if CLASS {
            pixel[1] = class as u8;
        }
    }

    /// Blend an area color with opacity `a`, which decides the class from one
    /// half on.
    #[inline(always)]
    fn tone(pixel: &mut [u8], y: u32, a: u32) {
        mix(pixel, y, a);
        if a >= HALF {
            Self::classify(pixel, PixelClass::Tone);
        }
    }

    /// Blend a color of opacity `a` through `coverage`, which is not zero.
    #[inline(always)]
    fn cover(pixel: &mut [u8], y: u32, a: u32, coverage: u32) {
        if coverage == 255 {
            return Self::tone(pixel, y, a);
        }
        let opacity = div255(a * coverage);
        if opacity != 0 {
            mix(pixel, y, opacity);
            Self::classify(pixel, PixelClass::Edge);
        }
    }

    /// Blend a text color of opacity `a` through `coverage`, which is not
    /// zero.
    #[inline(always)]
    fn ink(pixel: &mut [u8], y: u32, a: u32, coverage: u32) {
        let (below, class) = (pixel[0] as u32, pixel[1]);
        if a == 255 && coverage == 255 && y.abs_diff(below) >= MIN_INK_CONTRAST {
            // Inside a stroke.
            let class = if y < below {
                PixelClass::DarkInk
            } else {
                PixelClass::LightInk
            };
            pixel.copy_from_slice(&[y as u8, class as u8]);
            return;
        }
        Self::cover(pixel, y, a, coverage);
        if coverage < HALF {
            return;
        }
        if div255(y.abs_diff(below) * a) >= MIN_INK_CONTRAST {
            Self::classify(
                pixel,
                if y < below {
                    PixelClass::DarkInk
                } else {
                    PixelClass::LightInk
                },
            );
        } else if class == PixelClass::DarkInk as u8 || class == PixelClass::LightInk as u8 {
            // The strokes of one text overlap: the pixel stays ink.
            pixel[1] = class;
        }
    }
}

impl<const CLASS: bool> RenderTarget for GrayTarget<'_, CLASS> {
    fn is_gray(&self) -> bool {
        true
    }

    #[inline]
    fn draw_gray(&mut self, start: usize, row: super::gray_texture::Row<'_>) {
        use super::gray_texture::Row;
        let paint = |pixel: &mut [u8], y: u8, a: u8| {
            if a == 255 {
                pixel[0] = y;
                Self::classify(pixel, PixelClass::Tone);
            } else if a != 0 {
                Self::tone(pixel, y as u32, a as u32);
            }
        };
        match row {
            Row::Gray(values) if !CLASS => {
                self.bytes[start..start + values.len()].copy_from_slice(values);
            }
            Row::Gray(values) => {
                for (pixel, &y) in self.pixels(start, values.len()).zip(values) {
                    pixel.copy_from_slice(&[y, PixelClass::Tone as u8]);
                }
            }
            Row::GrayAlpha(samples) => {
                for (pixel, &[y, a]) in self.pixels(start, samples.len()).zip(samples) {
                    paint(pixel, y, a);
                }
            }
            Row::Indexed(indices, palette) => {
                for (pixel, &index) in self.pixels(start, indices.len()).zip(indices) {
                    let [y, _, _, a] = palette[index as usize];
                    paint(pixel, y, a);
                }
            }
        }
    }

    fn blit_gray(
        &mut self,
        start: usize,
        stride: usize,
        rows: super::gray_texture::Rows<'_>,
    ) -> bool {
        let Some(blitter) = self.blitter.as_deref_mut() else {
            return false;
        };
        let first = start * Self::BYTES;
        let end = first + ((rows.height - 1) * stride + rows.width) * Self::BYTES;
        blitter.blit(GrayBlit {
            pixels: &mut self.bytes[first..end],
            stride_bytes: stride * Self::BYTES,
            format: if CLASS {
                PixelFormat::Gray8Class
            } else {
                PixelFormat::Gray8
            },
            width: rows.width as u32,
            height: rows.height as u32,
            texels: rows.texels,
            texel_width: rows.texel_width,
            x: rows.x,
            y: rows.y,
            palette: rows.palette,
            revision: rows.revision,
        })
    }

    #[inline]
    fn pixel_len(&self) -> usize {
        self.bytes.len() / Self::BYTES
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        let at = offset * Self::BYTES;
        Self::tone(&mut self.bytes[at..at + Self::BYTES], luma(r, g, b), a);
    }

    #[inline]
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        let y = luma(r, g, b) as u8;
        let span = &mut self.bytes[start * Self::BYTES..(start + len) * Self::BYTES];
        if !CLASS {
            return span.fill(y);
        }
        let pixel = [y, PixelClass::Tone as u8];
        if let Some(words) = aligned_words_mut::<u32>(span) {
            return words.fill(u32::from_ne_bytes([pixel[0], pixel[1], pixel[0], pixel[1]]));
        }
        if let Some(words) = aligned_words_mut::<u16>(span) {
            return words.fill(u16::from_ne_bytes(pixel));
        }
        for out in span.as_chunks_mut::<2>().0 {
            *out = pixel;
        }
    }

    #[inline]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        if a == 0 {
            return;
        }
        if a >= 255 {
            return self.fill_opaque(start, len, r, g, b);
        }
        let y = luma(r, g, b);
        for pixel in self.pixels(start, len) {
            Self::tone(pixel, y, a);
        }
    }

    #[inline]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        for (pixel, &color) in self.pixels(start, colors.len()).zip(colors) {
            let (r, g, b, a) = channels(color);
            Self::tone(pixel, luma(r, g, b), a);
        }
    }

    #[inline]
    fn blend_coverage(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        let y = luma(r, g, b);
        for (pixel, &coverage) in self.pixels(start, coverages.len()).zip(coverages) {
            if coverage != 0 {
                Self::cover(pixel, y, a, coverage as u32);
            }
        }
    }

    fn blend_text(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        if !CLASS {
            return self.blend_coverage(start, coverages, r, g, b, a);
        }
        let y = luma(r, g, b);
        // Most of a glyph's cell is empty: skip it four pixels at a time.
        let (fours, rest) = coverages.as_chunks::<4>();
        let mut pixels = self.pixels(start, coverages.len());
        for four in fours {
            if u32::from_ne_bytes(*four) == 0 {
                pixels.nth(3);
                continue;
            }
            for (&coverage, pixel) in four.iter().zip(&mut pixels) {
                if coverage != 0 {
                    Self::ink(pixel, y, a, coverage as u32);
                }
            }
        }
        for (&coverage, pixel) in rest.iter().zip(&mut pixels) {
            if coverage != 0 {
                Self::ink(pixel, y, a, coverage as u32);
            }
        }
    }

    #[inline]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        let texels = src_bytes[..count * 2].as_chunks::<2>().0;
        for (pixel, &texel) in self.pixels(start, count).zip(texels) {
            let (r, g, b, _) = channels(expand_psm5650(u16::from_le_bytes(texel) as u32));
            Self::tone(pixel, luma(r, g, b), 255);
        }
    }

    #[inline]
    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        let texels = src_bytes[..count * 2].as_chunks::<2>().0;
        for (pixel, &texel) in self.pixels(start, count).zip(texels) {
            let (r, g, b, _) = channels(expand_rgb565(u16::from_le_bytes(texel) as u32));
            Self::tone(pixel, luma(r, g, b), 255);
        }
    }

    #[inline]
    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let row = (c.x1 - c.x0) as usize * Self::BYTES;
        let at = |y: i32| (y * stride + c.x0) as usize * Self::BYTES;
        if row != 0 {
            for y in c.y0 + 1..c.y1 {
                self.bytes.copy_within(at(c.y0)..at(c.y0) + row, at(y));
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    const TONE: u8 = PixelClass::Tone as u8;
    const EDGE: u8 = PixelClass::Edge as u8;
    const DARK: u8 = PixelClass::DarkInk as u8;
    const LIGHT: u8 = PixelClass::LightInk as u8;

    fn target(bytes: &mut [u8]) -> GrayTarget<'_, true> {
        GrayTarget {
            bytes,
            blitter: None,
        }
    }

    #[test]
    fn luminance_keeps_gray_and_weighs_channels() {
        for value in 0..=255 {
            assert_eq!(luma(value, value, value), value);
        }
        assert_eq!(luma(255, 0, 0), 54);
        assert_eq!(luma(0, 255, 0), 182);
        assert_eq!(luma(0, 0, 255), 19);
    }

    #[test]
    fn text_is_ink_from_half_coverage_and_takes_the_side_of_its_contrast() {
        let mut bytes = [255, TONE, 255, TONE, 255, TONE, 255, TONE, 0, TONE];
        target(&mut bytes).blend_text(0, &[0, 127, 128, 255, 0], 0, 0, 0, 255);
        assert_eq!(bytes, [255, TONE, 128, EDGE, 127, DARK, 0, DARK, 0, TONE]);
        let mut bytes = [0, TONE, 0, TONE, 160, TONE];
        target(&mut bytes).blend_text(0, &[127, 255, 255], 200, 200, 200, 255);
        assert_eq!(bytes, [100, EDGE, 200, LIGHT, 200, LIGHT]);
    }

    #[test]
    fn text_of_low_contrast_is_classed_like_any_mask() {
        // 20 levels of contrast: a mask of its own opacity.
        let mut bytes = [255, EDGE, 255, TONE];
        target(&mut bytes).blend_text(0, &[255, 200], 235, 235, 235, 255);
        assert_eq!([bytes[1], bytes[3]], [TONE, EDGE]);
        // Full contrast through an alpha of 24 is as faint.
        let mut bytes = [255, EDGE];
        target(&mut bytes).blend_text(0, &[255], 0, 0, 0, 24);
        assert_eq!(bytes, [231, EDGE]);
    }

    #[test]
    fn text_draws_the_same_pixels_in_groups_and_one_at_a_time() {
        // Runs of empty and full coverage of every length, at every start.
        let coverages: Vec<u8> = (0..400u32)
            .map(|i| match i * i / 7 % 5 {
                0 | 1 => 0,
                2 => 255,
                _ => (i * 37 % 256) as u8,
            })
            .collect();
        for (start, len) in (0..8).flat_map(|start| (0..40).map(move |len| (start, len))) {
            for (y, a) in [(0, 255), (255, 255), (90, 200), (240, 20)] {
                let mut at_once: Vec<u8> = (0..96u32)
                    .flat_map(|i| [(i * 91 % 256) as u8, (i % 4) as u8])
                    .collect();
                let mut one = at_once.clone();
                let row = &coverages[start * len..][..len];
                target(&mut at_once).blend_text(start, row, y, y, y, a);
                for (i, &coverage) in row.iter().enumerate() {
                    target(&mut one).blend_text(start + i, &[coverage], y, y, y, a);
                }
                assert_eq!(at_once, one);
            }
        }
    }

    #[test]
    fn overlapping_strokes_stay_ink() {
        let mut bytes = [255, TONE];
        target(&mut bytes).blend_text(0, &[255], 160, 160, 160, 255);
        target(&mut bytes).blend_text(0, &[200], 160, 160, 160, 255);
        assert_eq!(bytes, [160, DARK]);
    }

    #[test]
    fn masks_leave_edges_and_opacity_decides_the_rest() {
        let mut bytes = [255, DARK, 255, DARK, 255, DARK, 255, DARK];
        target(&mut bytes).blend_coverage(0, &[0, 1, 254, 255], 0, 0, 0, 255);
        assert_eq!(
            [bytes[1], bytes[3], bytes[5], bytes[7]],
            [DARK, EDGE, EDGE, TONE]
        );
        for (alpha, class) in [(0, DARK), (127, DARK), (128, TONE), (255, TONE)] {
            let mut bytes = [255, DARK];
            target(&mut bytes).blend_coverage(0, &[255], 0, 0, 0, alpha);
            assert_eq!(bytes[1], class);
            let mut bytes = [255, DARK];
            target(&mut bytes).blend_fill(0, 1, 0, 0, 0, alpha);
            assert_eq!(bytes[1], class);
        }
    }
}
