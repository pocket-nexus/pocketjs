//! Sampling for luminance surfaces. Y and straight alpha occupy separate
//! 16-bit lanes so each interpolation step truncates exactly like RGBA8.

use super::{
    div255, linear_sample_unchecked, unit_texel, PaletteHint, PaletteKind, RenderTarget, TexQuad,
    TexTriangle, TexView, SPAN,
};
use pocket_spec::tex_format;

type Palette = [[u8; 4]; 256];

/// A clipped row. All indexed entries have equal color channels.
pub(crate) enum Row<'a> {
    Gray(&'a [u8]),
    GrayAlpha(&'a [[u8; 2]]),
    Indexed(&'a [u8], &'a Palette),
}

/// The rows of a quad that draws one texel per pixel, untinted and at full
/// opacity, for [`RenderTarget::blit_gray`].
pub(crate) struct Rows<'a> {
    /// The whole texture, in rows of `texel_width`.
    pub texels: &'a [u8],
    pub texel_width: u32,
    /// The texel of the first pixel.
    pub x: u32,
    pub y: u32,
    pub width: usize,
    pub height: usize,
    pub palette: Option<&'a Palette>,
    pub revision: u64,
}

impl Row<'_> {
    pub(crate) fn len(&self) -> usize {
        match self {
            Self::Gray(row) | Self::Indexed(row, _) => row.len(),
            Self::GrayAlpha(row) => row.len(),
        }
    }
}

#[derive(Clone, Copy)]
enum Source<'a> {
    Gray(&'a [u8]),
    GrayAlpha(&'a [u8]),
    Alpha(&'a [u8]),
    Indexed(&'a [u8], &'a Palette),
}

pub(super) struct Image<'a> {
    source: Source<'a>,
    width: u32,
    height: u32,
    linear: bool,
    tint: [u32; 3],
    alpha: u32,
}

impl<'a> Image<'a> {
    pub(super) fn new(
        view: &TexView<'a>,
        handle: i32,
        palette_hint: PaletteHint<'_>,
        [r, g, b, alpha]: [u32; 4],
    ) -> Option<Self> {
        let count = view.w.checked_mul(view.h)?;
        if count == 0 || count > i32::MAX as u32 {
            return None;
        }
        let count = count as usize;
        let source = match view.format {
            tex_format::GRAY8 => Source::Gray(view.pixels.get(..count)?),
            tex_format::GRAY_ALPHA8 => Source::GrayAlpha(view.pixels.get(..count * 2)?),
            tex_format::A8 => Source::Alpha(view.pixels.get(..count)?),
            tex_format::INDEXED8 => {
                let indices = view.pixels.get(..count)?;
                let palette = view.palette?.get(..1024)?;
                match palette_hint.classify(handle, palette) {
                    PaletteKind::GrayRamp => Source::Gray(indices),
                    PaletteKind::GrayAlpha => {
                        Source::Indexed(indices, palette.as_chunks::<4>().0.try_into().ok()?)
                    }
                    // White-alpha pages carry shape or glyph coverage.
                    _ => return None,
                }
            }
            _ => return None,
        };
        Some(Self {
            source,
            width: view.w,
            height: view.h,
            linear: view.linear,
            tint: [r, g, b],
            alpha,
        })
    }

    #[inline(always)]
    fn fetch(&self, i: usize) -> u32 {
        let (y, a) = match self.source {
            Source::Gray(row) => (row[i], 255),
            Source::GrayAlpha(row) => (row[2 * i], row[2 * i + 1]),
            Source::Alpha(row) => (255, row[i]),
            Source::Indexed(row, palette) => {
                let [y, _, _, a] = palette[row[i] as usize];
                (y, a)
            }
        };
        y as u32 | ((a as u32) << 16)
    }

    #[inline(always)]
    fn modulate(&self, ya: u32) -> [u8; 2] {
        let y = ya & 255;
        let [r, g, b] = self.tint;
        let value = if r == g && g == b {
            div255(y * r)
        } else {
            // Match the three rounding steps of colored modulation without
            // expanding the texture or its filtered samples to RGBA.
            super::gray::luma(div255(y * r), div255(y * g), div255(y * b))
        };
        [value as u8, div255((ya >> 16) * self.alpha) as u8]
    }

    #[inline]
    pub(super) fn sample(&self, u: f32, v: f32) -> [u8; 2] {
        let ya = if self.linear {
            let s = linear_sample_unchecked(self.width, self.height, u, v);
            let lerp = |a: u32, b: u32, f: u32| ((a * (256 - f) + b * f) >> 8) & 0xff00ff;
            let row = |y: u32| {
                let base = y * self.width;
                lerp(
                    self.fetch((base + s.x0) as usize),
                    self.fetch((base + s.x1) as usize),
                    s.fx,
                )
            };
            lerp(row(s.y0), row(s.y1), s.fy)
        } else {
            let x = ((u * self.width as f32) as u32).min(self.width - 1);
            let y = ((v * self.height as f32) as u32).min(self.height - 1);
            self.fetch((y * self.width + x) as usize)
        };
        self.modulate(ya)
    }

    /// `revision` is that of the resources the texture comes from.
    pub(super) fn quad<T: RenderTarget>(
        &self,
        target: &mut T,
        stride: i32,
        quad: &TexQuad,
        revision: u64,
    ) {
        let c = quad.clip;
        let width = (c.x1 - c.x0) as usize;
        let unit = unit_texel(target, quad, self.linear);
        if let (Some((tx, ty)), [255, 255, 255], 255) = (unit, self.tint, self.alpha) {
            let source = match self.source {
                Source::Gray(texels) => Some((texels, None)),
                Source::Indexed(texels, palette) => Some((texels, Some(palette))),
                Source::GrayAlpha(_) | Source::Alpha(_) => None,
            };
            let height = (c.y1 - c.y0) as usize;
            // The rows that follow index the same texels.
            let fits = tx >= 0
                && ty >= 0
                && tx as usize + width <= self.width as usize
                && ty as usize + height <= self.height as usize;
            if let (Some((texels, palette)), true) = (source, fits) {
                let rows = Rows {
                    texels,
                    texel_width: self.width,
                    x: tx as u32,
                    y: ty as u32,
                    width,
                    height,
                    palette,
                    revision,
                };
                let start = (c.y0 * stride + c.x0) as usize;
                if target.blit_gray(start, stride as usize, rows) {
                    return;
                }
            }
        }
        let mut samples = [[0; 2]; SPAN];
        for y in c.y0..c.y1 {
            let start = (y * stride + c.x0) as usize;
            let first =
                unit.map(|(tx, ty)| (ty + y - c.y0) as usize * self.width as usize + tx as usize);
            if let (Some(i), [255, 255, 255], 255) = (first, self.tint, self.alpha) {
                let row = match self.source {
                    Source::Gray(p) => Some(Row::Gray(&p[i..i + width])),
                    Source::Indexed(p, pal) => Some(Row::Indexed(&p[i..i + width], pal)),
                    Source::GrayAlpha(p) => {
                        Some(Row::GrayAlpha(&p.as_chunks::<2>().0[i..i + width]))
                    }
                    Source::Alpha(_) => None,
                };
                if let Some(row) = row {
                    target.draw_gray(start, row);
                    continue;
                }
            }
            let v = quad.v(y);
            for x in (0..width).step_by(SPAN) {
                let row = &mut samples[..SPAN.min(width - x)];
                if let Some(i) = first {
                    for (j, sample) in row.iter_mut().enumerate() {
                        *sample = self.modulate(self.fetch(i + x + j));
                    }
                } else {
                    for (j, sample) in row.iter_mut().enumerate() {
                        *sample = self.sample(quad.u(c.x0 + (x + j) as i32), v);
                    }
                }
                target.draw_gray(start + x, Row::GrayAlpha(row));
            }
        }
    }

    pub(super) fn triangle<T: RenderTarget>(
        &self,
        target: &mut T,
        stride: i32,
        triangle: TexTriangle,
    ) {
        triangle.draw_samples(
            stride,
            |u, v| self.sample(u, v),
            |start, row| target.draw_gray(start, Row::GrayAlpha(row)),
        );
    }
}
