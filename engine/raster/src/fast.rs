//! What `RasterQuality::Fast` draws in place of the exact arithmetic, on
//! little-endian RGB565 targets. Without the `fast` feature no target reaches
//! these kernels ([`RenderTarget::FAST`]) and the linker drops them.
//!
//! - Alpha has 33 levels. The channels of a pixel then fit one register with
//!   room for their products, and one multiply blends all three.
//! - A linear texture is sampled at half texels: each axis takes one texel or
//!   the mean of two, without a multiply.
//! - A color ramp changes once per pixel pair.
//!
//! Glyphs, rounded corners and shadows keep the exact blend: their
//! backgrounds repeat, which makes it as cheap, and 33 levels would show as
//! bands in a shadow. So does a rectangle where its background repeats, see
//! [`FillBlender::rect_fast`](crate::rgb565::FillBlender::rect_fast).

use core::mem::MaybeUninit;
use core::ops::Range;

use crate::rgb565::{blit_rgba8888_with, pack_rgba8888, PairBlend};
use crate::{
    aligned_words, bgr565_to_rgb565, pack_rgb565, pack_rgba4444_to_rgb565, FixedTriInput,
    FixedTriSetup, RenderTarget, Scratch, TexQuad, Texels, Word, SPAN,
};

/// Opaque on the 33-level alpha scale.
const OPAQUE: u32 = 32;

/// Green, red and blue of an RGB565 pixel in bits `21..27`, `11..16` and
/// `0..5`, with five free bits above each.
const FIELDS: u32 = 0x07e0_f81f;
/// The channels of a pixel pair that [`FIELDS`] leaves out, five bits down.
const OTHER_FIELDS: u32 = 0x07c0_f83f;
/// One half in each channel of a product with [`FIELDS`].
const HALF: u32 = 0x0200_8010;
/// One half in each channel of a product with [`OTHER_FIELDS`].
const OTHER_HALF: u32 = 0x0400_8010;

/// An 8-bit alpha on the 33-level scale.
#[inline(always)]
fn level(alpha: u32) -> u32 {
    (alpha + 4) >> 3
}

/// The channels of one RGB565 pixel as [`FIELDS`].
#[inline(always)]
fn spread(pixel: u32) -> u32 {
    (pixel | (pixel << 16)) & FIELDS
}

/// Blend a color given as [`FIELDS`] at a level below [`OPAQUE`].
#[inline(always)]
fn mix(pixel: &mut u16, color: u32, level: u32) {
    let under = spread(u32::from(*pixel));
    let change = color.wrapping_sub(under).wrapping_mul(level);
    let mixed = under.wrapping_add(change.wrapping_add(HALF) >> 5) & FIELDS;
    *pixel = (mixed | (mixed >> 16)) as u16;
}

/// Blend an RGB565 color.
#[inline(always)]
fn put(pixel: &mut u16, color: u32, level: u32) {
    if level == OPAQUE {
        *pixel = color as u16;
    } else if level != 0 {
        mix(pixel, spread(color), level);
    }
}

/// One color ready to blend over pixel pairs.
#[derive(Clone, Copy)]
pub(crate) struct Pair {
    fields: u32,
    other: u32,
    inverse: u32,
}

impl Pair {
    /// An RGB565 color at `level`.
    #[inline(always)]
    fn new(color: u32, level: u32) -> Self {
        let pair = color * 0x0001_0001;
        Self {
            fields: (pair & FIELDS) * level + HALF,
            other: ((pair >> 5) & OTHER_FIELDS) * level + OTHER_HALF,
            inverse: OPAQUE - level,
        }
    }

    /// A color of 8-bit channels.
    #[inline]
    pub fn flat([r, g, b, a]: [u32; 4]) -> Self {
        Self::new(u32::from(pack_rgb565(r, g, b)), level(a))
    }
}

impl PairBlend for Pair {
    #[inline(always)]
    fn over(&self, pair: u32) -> u32 {
        let fields = (pair & FIELDS) * self.inverse + self.fields;
        let other = ((pair >> 5) & OTHER_FIELDS) * self.inverse + self.other;
        ((fields >> 5) & FIELDS) | (other & (OTHER_FIELDS << 5))
    }
}

/// Split a span into a pixel before the first aligned pair, the pairs, and a
/// pixel after the last.
#[inline(always)]
fn pairs(pixels: &mut [u16]) -> (&mut [u16], &mut [u32], &mut [u16]) {
    // SAFETY: any two pixels are a valid `u32`.
    unsafe { pixels.align_to_mut::<u32>() }
}

/// Store or blend a row of a color ramp. `at` and `step` hold red, green,
/// blue and alpha with 16 fraction bits.
pub(crate) fn ramp(pixels: &mut [u16], mut at: [u32; 4], step: [u32; 4], opaque: bool) {
    #[inline(always)]
    fn shade([r, g, b, a]: [u32; 4]) -> (u32, u32) {
        (
            ((r >> 8) & 0xf800) | ((g >> 13) & 0x07e0) | (b >> 19),
            level(a >> 16),
        )
    }
    #[inline(always)]
    fn advance(at: &mut [u32; 4], step: [u32; 4]) {
        for (at, step) in at.iter_mut().zip(step) {
            *at = at.wrapping_add(step);
        }
    }
    let (head, body, tail) = pairs(pixels);
    for pixel in head {
        let (color, level) = shade(at);
        put(pixel, color, level);
        advance(&mut at, step);
    }
    let twice = step.map(|step| step.wrapping_mul(2));
    // A pair takes the color halfway between its pixels.
    let mut middle = at;
    advance(&mut middle, step.map(|step| (step as i32 / 2) as u32));
    advance(
        &mut at,
        twice.map(|step| step.wrapping_mul(body.len() as u32)),
    );
    if opaque {
        for pair in body {
            *pair = shade(middle).0 * 0x0001_0001;
            advance(&mut middle, twice);
        }
    } else {
        for pair in body {
            let (color, level) = shade(middle);
            *pair = Pair::new(color, level).over(*pair);
            advance(&mut middle, twice);
        }
    }
    for pixel in tail {
        let (color, level) = shade(at);
        put(pixel, color, level);
    }
}

/// Blend RGBA8888 texels over a span.
pub(crate) fn blit(pixels: &mut [u16], texels: &[u32]) {
    blit_rgba8888_with(pixels, texels, |pixel, texel| {
        draw::<Rgba8888>(pixel, texel, OPAQUE)
    });
}

/// The texels of one format.
trait Source: Copy {
    /// # Safety
    ///
    /// The texture has a texel `index`.
    unsafe fn texel(self, index: usize) -> u32;
    /// The mean of two texels, each channel rounded down.
    fn mean(a: u32, b: u32) -> u32;
}

/// Texels with a color of their own.
trait Colored: Source {
    /// The alpha of an opaque texel: 255 or a divisor of it.
    const MAX: u32;
    fn alpha(texel: u32) -> u32;
    /// The RGB565 color.
    fn color(texel: u32) -> u32;
    /// The color as [`FIELDS`].
    #[inline(always)]
    fn fields(texel: u32) -> u32 {
        spread(Self::color(texel))
    }
}

/// The level of a format's `alpha` under `scale`, which is the level of
/// `MAX` times `255 / MAX`.
#[inline(always)]
fn scaled_level(alpha: u32, scale: u32) -> u32 {
    (alpha * scale + 128) >> 8
}

/// Blend a texel; `scale` as in [`scaled_level`].
#[inline(always)]
fn draw<S: Colored>(pixel: &mut u16, texel: u32, scale: u32) {
    let level = scaled_level(S::alpha(texel), scale);
    if level == OPAQUE {
        *pixel = S::color(texel) as u16;
    } else if level != 0 {
        mix(pixel, S::fields(texel), level);
    }
}

/// The mean of packed channels. `high` leaves out the lowest bit of each.
#[inline(always)]
fn packed_mean(a: u32, b: u32, high: u32) -> u32 {
    (a & b) + (((a ^ b) & high) >> 1)
}

#[derive(Clone, Copy)]
struct Rgba8888<'a>(&'a [u32]);

impl Source for Rgba8888<'_> {
    #[inline(always)]
    unsafe fn texel(self, index: usize) -> u32 {
        unsafe { *self.0.get_unchecked(index) }
    }
    #[inline(always)]
    fn mean(a: u32, b: u32) -> u32 {
        packed_mean(a, b, 0xfefe_fefe)
    }
}

impl Colored for Rgba8888<'_> {
    const MAX: u32 = 255;
    #[inline(always)]
    fn alpha(texel: u32) -> u32 {
        texel >> 24
    }
    #[inline(always)]
    fn color(texel: u32) -> u32 {
        pack_rgba8888(texel)
    }
    #[inline(always)]
    fn fields(texel: u32) -> u32 {
        ((texel << 8) & 0xf800) | ((texel << 11) & 0x07e0_0000) | ((texel >> 19) & 0x1f)
    }
}

#[derive(Clone, Copy)]
struct Rgba4444<'a>(&'a [u16]);

impl Source for Rgba4444<'_> {
    #[inline(always)]
    unsafe fn texel(self, index: usize) -> u32 {
        u32::from(unsafe { *self.0.get_unchecked(index) })
    }
    #[inline(always)]
    fn mean(a: u32, b: u32) -> u32 {
        packed_mean(a, b, 0xeeee)
    }
}

impl Colored for Rgba4444<'_> {
    const MAX: u32 = 15;
    #[inline(always)]
    fn alpha(texel: u32) -> u32 {
        texel >> 12
    }
    #[inline(always)]
    fn color(texel: u32) -> u32 {
        u32::from(pack_rgba4444_to_rgb565(texel))
    }
}

#[derive(Clone, Copy)]
struct Opaque565<'a, const SWAP_RB: bool>(&'a [u16]);

impl<const SWAP_RB: bool> Source for Opaque565<'_, SWAP_RB> {
    #[inline(always)]
    unsafe fn texel(self, index: usize) -> u32 {
        u32::from(unsafe { *self.0.get_unchecked(index) })
    }
    #[inline(always)]
    fn mean(a: u32, b: u32) -> u32 {
        packed_mean(a, b, 0xf7de)
    }
}

impl<const SWAP_RB: bool> Colored for Opaque565<'_, SWAP_RB> {
    const MAX: u32 = 1;
    #[inline(always)]
    fn alpha(_: u32) -> u32 {
        1
    }
    #[inline(always)]
    fn color(texel: u32) -> u32 {
        if SWAP_RB {
            u32::from(bgr565_to_rgb565(texel as u16))
        } else {
            texel
        }
    }
}

#[derive(Clone, Copy)]
struct Indexed<'a>(&'a [u8], &'a [u32; 256]);

impl Source for Indexed<'_> {
    #[inline(always)]
    unsafe fn texel(self, index: usize) -> u32 {
        self.1[usize::from(unsafe { *self.0.get_unchecked(index) })]
    }
    #[inline(always)]
    fn mean(a: u32, b: u32) -> u32 {
        Rgba8888::mean(a, b)
    }
}

impl Colored for Indexed<'_> {
    const MAX: u32 = 255;
    #[inline(always)]
    fn alpha(texel: u32) -> u32 {
        Rgba8888::alpha(texel)
    }
    #[inline(always)]
    fn color(texel: u32) -> u32 {
        Rgba8888::color(texel)
    }
    #[inline(always)]
    fn fields(texel: u32) -> u32 {
        Rgba8888::fields(texel)
    }
}

/// 8-bit coverage of a color the caller keeps.
#[derive(Clone, Copy)]
struct Mask<'a>(&'a [u8]);

impl Source for Mask<'_> {
    #[inline(always)]
    unsafe fn texel(self, index: usize) -> u32 {
        u32::from(unsafe { *self.0.get_unchecked(index) })
    }
    #[inline(always)]
    fn mean(a: u32, b: u32) -> u32 {
        (a + b) / 2
    }
}

/// A texture whose format the loops over rows do not know: they exist once,
/// and the loops over pixels once per format.
trait Image {
    /// The alpha of an opaque texel.
    fn max(&self) -> u32;

    /// Blend one texel per pixel from the texel `first` on. `scale` as in
    /// [`scaled_level`].
    ///
    /// # Safety
    ///
    /// The texture has these texels.
    unsafe fn copy(&self, pixels: &mut [u16], first: usize, scale: u32);

    /// Blend the texels sampled at `at` and at each `step` after it.
    ///
    /// # Safety
    ///
    /// As for [`sample`] at every pixel.
    unsafe fn sample(
        &self,
        pixels: &mut [u16],
        width: usize,
        at: [i32; 2],
        step: [i32; 2],
        scale: u32,
    );

    /// Write the RGB565 color and the alpha at each of `columns`, which count
    /// half texels from the texel `first`. Gives the bits all alphas share.
    ///
    /// # Safety
    ///
    /// The texture has the texel of each column, and the texel after a half
    /// one.
    unsafe fn convert(
        &self,
        first: usize,
        columns: &[u16],
        colors: &mut [MaybeUninit<u16>; SPAN],
        alphas: &mut [MaybeUninit<u8>; SPAN],
    ) -> u32;
}

impl<S: Colored> Image for S {
    fn max(&self) -> u32 {
        S::MAX
    }

    unsafe fn copy(&self, pixels: &mut [u16], first: usize, scale: u32) {
        for (index, pixel) in pixels.iter_mut().enumerate() {
            draw::<S>(pixel, unsafe { self.texel(first + index) }, scale);
        }
    }

    unsafe fn sample(
        &self,
        pixels: &mut [u16],
        width: usize,
        at: [i32; 2],
        step: [i32; 2],
        scale: u32,
    ) {
        unsafe {
            sample_run(pixels, *self, width, at, step, |pixel, texel| {
                draw::<S>(pixel, texel, scale)
            })
        }
    }

    unsafe fn convert(
        &self,
        first: usize,
        columns: &[u16],
        colors: &mut [MaybeUninit<u16>; SPAN],
        alphas: &mut [MaybeUninit<u8>; SPAN],
    ) -> u32 {
        let source = *self;
        let mut all = S::MAX;
        for ((&column, color), alpha) in columns.iter().zip(colors).zip(alphas) {
            let at = first + usize::from(column) / 2;
            let mut texel = unsafe { source.texel(at) };
            if column & 1 != 0 {
                texel = S::mean(texel, unsafe { source.texel(at + 1) });
            }
            color.write(S::color(texel) as u16);
            alpha.write(S::alpha(texel) as u8);
            all &= S::alpha(texel);
        }
        all
    }
}

/// Call `draw` with the image of `count` texels; false for storage the
/// kernels do not read.
fn with_image(texels: Texels<'_>, count: usize, draw: &mut dyn FnMut(&dyn Image) -> bool) -> bool {
    fn words<T: Word>(bytes: &[u8], count: usize) -> Option<&[T]> {
        aligned_words(bytes).filter(|words| words.len() >= count)
    }
    match texels {
        Texels::Rgba8888(bytes) => words(bytes, count).is_some_and(|w| draw(&Rgba8888(w))),
        Texels::Rgba4444(bytes) => words(bytes, count).is_some_and(|w| draw(&Rgba4444(w))),
        Texels::Bgr565(bytes) => words(bytes, count).is_some_and(|w| draw(&Opaque565::<true>(w))),
        Texels::Rgb565(bytes) => words(bytes, count).is_some_and(|w| draw(&Opaque565::<false>(w))),
        Texels::Indexed(bytes, palette) if bytes.len() >= count => words(palette, 256)
            .and_then(|colors| colors.first_chunk())
            .is_some_and(|colors| draw(&Indexed(bytes, colors))),
        _ => false,
    }
}

/// [`scaled_level`]'s scale for an image faded to `alpha`.
fn image_scale(image: &dyn Image, alpha: u32) -> u32 {
    level(alpha) * (255 / image.max())
}

/// Draw a textured quad faded to `alpha`; false when nothing was drawn.
pub(crate) fn tex_quad<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    texels: Texels<'_>,
    linear: bool,
    alpha: u32,
) -> bool {
    // Twice a texel index, and the step to the next one, fit 16 bits.
    if quad.width >= 1 << 15 || quad.height >= 1 << 15 {
        return false;
    }
    let count = quad.width as usize * quad.height as usize;
    with_image(texels, count, &mut |image| {
        let scale = image_scale(image, alpha);
        if !(linear && draw_minified(target, stride, quad, image, scale)) {
            draw_quad(target, stride, quad, image, linear, scale);
        }
        true
    })
}

/// Quads are drawn in columns of `SPAN` pixels. Each texel row is converted
/// once per column and serves every pixel row that samples it.
#[inline(never)]
fn draw_quad<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    image: &dyn Image,
    linear: bool,
    scale: u32,
) {
    let c = quad.clip;
    let width = quad.width as usize;
    let max = image.max();
    let solid = scaled_level(max, scale) == OPAQUE;
    // The sample position of a pixel in half texels from the first texel.
    let half_texels = |at: f32, extent: u32| {
        let at = at * extent as f32;
        let half = if linear {
            (at * 2.0 - 0.5) as i32
        } else {
            at as i32 * 2
        };
        half.clamp(0, 2 * (extent as i32 - 1)) as usize
    };
    let mut columns = Scratch::new();
    let mut rows = [const { (Scratch::<u16>::new(), Scratch::<u8>::new()) }; 2];
    let mut band = c.x0;
    while band < c.x1 {
        let count = ((c.x1 - band) as usize).min(SPAN);
        let columns = columns.fill(count, |index| {
            half_texels(quad.u(band + index as i32), quad.width) as u16
        });
        // One texel per pixel, none between two.
        let unit = columns[0] & 1 == 0 && columns.windows(2).all(|pair| pair[1] == pair[0] + 2);
        let mut held = [usize::MAX; 2];
        let mut opaque = [false; 2];
        for py in c.y0..c.y1 {
            let Some(pixels) = target.rgb565_span((py * stride + band) as usize, count) else {
                continue;
            };
            let half = half_texels(quad.v(py), quad.height);
            let (top, bottom) = (half / 2, half.div_ceil(2));
            // SAFETY: `half_texels` keeps every sample, and the texel after a
            // half one, within the `width * height` texels of the image.
            if unit && top == bottom {
                let first = top * width + usize::from(columns[0]) / 2;
                unsafe { image.copy(pixels, first, scale) };
                continue;
            }
            for row in top..=bottom {
                let slot = row & 1;
                if held[slot] != row {
                    held[slot] = row;
                    let (colors, alphas) = &mut rows[slot];
                    // SAFETY: as above.
                    let all = unsafe {
                        image.convert(row * width, columns, &mut colors.0, &mut alphas.0)
                    };
                    opaque[slot] = solid && all == max;
                }
            }
            // SAFETY: `held` names the rows filled with `count` elements.
            let [upper, lower] = [top, bottom].map(|row| {
                let (colors, alphas) = &rows[row & 1];
                unsafe { (colors.filled(count), alphas.filled(count)) }
            });
            let opaque = opaque[top & 1] && opaque[bottom & 1];
            if top == bottom {
                if opaque {
                    pixels.copy_from_slice(upper.0);
                } else {
                    for ((pixel, &color), &alpha) in pixels.iter_mut().zip(upper.0).zip(upper.1) {
                        put(
                            pixel,
                            u32::from(color),
                            scaled_level(u32::from(alpha), scale),
                        );
                    }
                }
            } else {
                let both = upper.0.iter().zip(lower.0);
                let both = both.map(|(&a, &b)| packed_mean(u32::from(a), u32::from(b), 0xf7de));
                if opaque {
                    for (pixel, color) in pixels.iter_mut().zip(both) {
                        *pixel = color as u16;
                    }
                } else {
                    let alphas = upper.1.iter().zip(lower.1);
                    for ((pixel, color), (&a, &b)) in pixels.iter_mut().zip(both).zip(alphas) {
                        let alpha = (u32::from(a) + u32::from(b)) / 2;
                        put(pixel, color, scaled_level(alpha, scale));
                    }
                }
            }
        }
        band += count as i32;
    }
}

/// Draw a linear quad whose pixel rows share no texel row, which leaves
/// nothing to keep from one to the next; false for any other.
#[inline(never)]
fn draw_minified<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    quad: &TexQuad,
    image: &dyn Image,
    scale: u32,
) -> bool {
    let c = quad.clip;
    let count = (c.x1 - c.x0) as usize;
    let texel_rows = (quad.v1 - quad.v0).abs() * quad.height as f32;
    let fixed = |texels: f32| (texels * 65536.0) as i32;
    let step = fixed((quad.u1 - quad.u0) * quad.width as f32 * quad.inv_w);
    if texel_rows < quad.h as f32 || step.checked_mul(count as i32).is_none() {
        return false;
    }
    // From the edge of the quad, so that a clip moves no sample.
    let u =
        fixed(quad.u(quad.x) * quad.width as f32).wrapping_add(step.wrapping_mul(c.x0 - quad.x));
    for py in c.y0..c.y1 {
        if let Some(pixels) = target.rgb565_span((py * stride + c.x0) as usize, count) {
            let v = fixed(quad.v(py) * quad.height as f32);
            Samples::new([u, v], [step, 0], [quad.width, quad.height]).draw(pixels, image, scale);
        }
    }
    true
}

/// Draw the rows of a textured triangle faded to `alpha`; false when nothing
/// was drawn.
pub(crate) fn tex_tri<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    input: &FixedTriInput,
    texels: Texels<'_>,
    alpha: u32,
) -> bool {
    let count = input.width as usize * input.height as usize;
    with_image(texels, count, &mut |image| {
        let scale = image_scale(image, alpha);
        draw_tri(stride, input, &mut |start, count, samples| {
            if let Some(pixels) = target.rgb565_span(start, count) {
                samples.draw(pixels, image, scale);
            }
        })
    })
}

/// [`tex_tri`] for coverage of one color, blended exactly.
pub(crate) fn mask_tri<T: RenderTarget>(
    target: &mut T,
    stride: i32,
    input: &FixedTriInput,
    mask: &[u8],
    [r, g, b, a]: [u32; 4],
) -> bool {
    if mask.len() < input.width as usize * input.height as usize {
        return false;
    }
    let mut coverage = [0u8; SPAN];
    draw_tri(stride, input, &mut |mut start, mut left, mut samples| {
        while left > 0 {
            let count = left.min(SPAN);
            samples.runs(count, &mut |part, at, step| {
                let (out, width) = (&mut coverage[part], samples.width);
                // SAFETY: `runs` keeps the samples in the texture.
                unsafe {
                    sample_run(out, Mask(mask), width, at, step, |out, texel| {
                        *out = texel as u8
                    })
                };
            });
            target.blend_coverage(start, &coverage[..count], r, g, b, a);
            samples.at = samples.after(count);
            start += count;
            left -= count;
        }
    })
}

/// Texture coordinates along a pixel row with 16 fraction bits, a quarter
/// texel before the sample: bit 15 then tells whether the nearest half texel
/// lies between two texels.
#[derive(Clone, Copy)]
struct Samples {
    at: [i32; 2],
    step: [i32; 2],
    /// The last texel of each axis.
    max: [i32; 2],
    width: usize,
}

/// The texel at a sample position.
///
/// # Safety
///
/// `u` and `v` lie between the first and the last texel of their axes. A half
/// one then has a texel after it.
#[inline(always)]
unsafe fn sample<S: Source>(source: S, width: usize, u: i32, v: i32) -> u32 {
    let at = (v >> 16) as usize * width + (u >> 16) as usize;
    let (half_u, half_v) = (u & 0x8000 != 0, v & 0x8000 != 0);
    unsafe {
        let mut texel = source.texel(at);
        if half_u {
            texel = S::mean(texel, source.texel(at + 1));
        }
        if half_v {
            let mut below = source.texel(at + width);
            if half_u {
                below = S::mean(below, source.texel(at + width + 1));
            }
            texel = S::mean(texel, below);
        }
        texel
    }
}

/// Call `store` with the texel sampled for each element of `out`.
///
/// # Safety
///
/// As for [`sample`] at every element.
#[inline(always)]
unsafe fn sample_run<S: Source, O>(
    out: &mut [O],
    source: S,
    width: usize,
    [mut u, mut v]: [i32; 2],
    [du, dv]: [i32; 2],
    store: impl Fn(&mut O, u32),
) {
    for out in out {
        store(out, unsafe { sample(source, width, u, v) });
        u = u.wrapping_add(du);
        v = v.wrapping_add(dv);
    }
}

#[inline(always)]
fn add(a: [i32; 2], b: [i32; 2]) -> [i32; 2] {
    [a[0].wrapping_add(b[0]), a[1].wrapping_add(b[1])]
}

impl Samples {
    /// `at` in texels from the edge of the texture, whose texel centers lie
    /// at one half.
    #[inline]
    fn new(at: [i32; 2], step: [i32; 2], [width, height]: [u32; 2]) -> Self {
        Self {
            at: at.map(|at| at.wrapping_sub(0x4000)),
            step,
            max: [width, height].map(|extent| (extent as i32 - 1) << 16),
            width: width as usize,
        }
    }

    /// The position `count` pixels on.
    #[inline]
    fn after(&self, count: usize) -> [i32; 2] {
        add(
            self.at,
            self.step.map(|step| step.wrapping_mul(count as i32)),
        )
    }

    /// Call `run` with parts of a row of `count` pixels, the position of
    /// their first pixel and the step to the next. Every position lies in
    /// the texture: a pixel outside becomes a part at its nearest texel.
    fn runs(&self, count: usize, run: &mut dyn FnMut(Range<usize>, [i32; 2], [i32; 2])) {
        let nearest = |[u, v]: [i32; 2]| [u.clamp(0, self.max[0]), v.clamp(0, self.max[1])];
        // The texture is convex: past the pixels that leave it at either end,
        // the row stays inside.
        let (mut first, mut last) = (0, count);
        let mut at = self.at;
        while first < last && nearest(at) != at {
            run(first..first + 1, nearest(at), [0; 2]);
            at = add(at, self.step);
            first += 1;
        }
        while first < last {
            let end = self.after(last - 1);
            if nearest(end) == end {
                run(first..last, at, self.step);
                break;
            }
            last -= 1;
            run(last..last + 1, nearest(end), [0; 2]);
        }
    }

    /// Blend the row into `pixels`.
    fn draw(&self, pixels: &mut [u16], image: &dyn Image, scale: u32) {
        self.runs(pixels.len(), &mut |part, at, step| {
            // SAFETY: `runs` keeps the samples in the texture.
            unsafe { image.sample(&mut pixels[part], self.width, at, step, scale) }
        });
    }
}

/// Call `row` with the start, the length and the samples of each pixel row
/// of a triangle; false for a triangle the fixed-point setup cannot hold.
fn draw_tri(
    stride: i32,
    input: &FixedTriInput,
    row: &mut dyn FnMut(usize, usize, Samples),
) -> bool {
    let Some(mut setup) = FixedTriSetup::new(input) else {
        return false;
    };
    let step = [setup.du_dx, setup.dv_dx];
    let mut left = [setup.u_row, setup.v_row];
    for py in input.min_y..input.max_y {
        let (first, end) = setup.rows.next_span();
        if first < end {
            let at = add(left, step.map(|step| step.wrapping_mul(first)));
            let samples = Samples::new(at, step, [input.width, input.height]);
            let start = (py * stride + input.min_x + first) as usize;
            row(start, (end - first) as usize, samples);
        }
        left = add(left, [setup.du_dy, setup.dv_dy]);
    }
    true
}

/// The alpha a white modulation color fades to.
#[inline]
pub(crate) fn fade(modulate: u32) -> Option<u32> {
    (modulate & 0x00ff_ffff == 0x00ff_ffff).then_some(modulate >> 24)
}
