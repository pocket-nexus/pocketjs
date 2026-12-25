//! RGB565 rectangle kernels for 32-bit cores.
//!
//! A pixel is 16 bits and a store is 32, so the kernels work on pixel pairs
//! where alignment allows. UI pixels repeat: most translucent fills and most
//! antialiased edges land on a flat background. The blenders keep the last
//! background and the color it blended to, and reuse the color while the
//! background stays the same. The stored pixel is the one the per-pixel
//! arithmetic produces.
//!
//! Every kernel takes the first pixel of a rectangle and the distance between
//! its rows in pixels.

use crate::fast;

#[inline(always)]
unsafe fn fill_row(mut at: *mut u16, width: usize, value: u16, word: u32) {
    unsafe {
        let end = at.add(width);
        if width < 4 {
            while at < end {
                *at = value;
                at = at.add(1);
            }
            return;
        }
        if at as usize & 2 != 0 {
            *at = value;
            at = at.add(1);
        }
        let mut words = at.cast::<u32>();
        let mut left = (end.offset_from(at) as usize) / 2;
        while left >= 8 {
            words.cast::<[u32; 8]>().write([word; 8]);
            words = words.add(8);
            left -= 8;
        }
        while left != 0 {
            *words = word;
            words = words.add(1);
            left -= 1;
        }
        let at = words.cast::<u16>();
        if at < end {
            *at = value;
        }
    }
}

/// Store `value` into every pixel of a span.
#[inline]
pub(crate) fn fill(pixels: &mut [u16], value: u16) {
    // SAFETY: the span is `pixels`.
    unsafe {
        fill_row(
            pixels.as_mut_ptr(),
            pixels.len(),
            value,
            u32::from(value) * 0x0001_0001,
        );
    }
}

/// Store `value` into every pixel of a rectangle.
///
/// # Safety
///
/// `at` is valid for writes of `height` rows of `width` pixels, `stride`
/// pixels apart, with `width <= stride`.
pub(crate) unsafe fn fill_rect(
    mut at: *mut u16,
    stride: usize,
    mut width: usize,
    mut height: usize,
    value: u16,
) {
    if width == stride {
        width *= height;
        height = 1;
    }
    let word = u32::from(value) * 0x0001_0001;
    while height != 0 {
        unsafe { fill_row(at, width, value, word) };
        at = at.wrapping_add(stride);
        height -= 1;
    }
}

/// The even or the odd channels of an RGBA8888 color as 16-bit lanes.
const LANES: u32 = 0x00ff_00ff;

/// Two neighbouring pixels as the word that holds them.
#[inline(always)]
fn pair_word(first: u32, second: u32) -> u32 {
    if cfg!(target_endian = "little") {
        first | (second << 16)
    } else {
        (first << 16) | second
    }
}

/// A straight-alpha source color split into the two lanes [`blend`] uses.
#[derive(Clone, Copy)]
pub(crate) struct Source {
    /// Red in bits `0..8`, blue in bits `16..24`.
    rb: u32,
    g: u32,
}

impl Source {
    #[inline(always)]
    pub fn new(r: u32, g: u32, b: u32) -> Self {
        Self {
            rb: r | (b << 16),
            g,
        }
    }

    /// The color of an RGBA8888 texel, red in its low byte.
    #[inline(always)]
    pub fn texel(texel: u32) -> Self {
        Self {
            rb: texel & LANES,
            g: (texel >> 8) & 0xff,
        }
    }
}

/// Red and blue of an RGB565 pixel as 8-bit lanes at bits `0` and `16`, and
/// its 8-bit green.
#[inline(always)]
fn expand(pixel: u32) -> (u32, u32) {
    let rb = (pixel >> 11) | ((pixel & 0x1f) << 16);
    let g = (pixel >> 5) & 0x3f;
    ((rb << 3) | ((rb >> 2) & 0x0007_0007), (g << 2) | (g >> 4))
}

/// `div255` over two 16-bit lanes holding at most `255 * 255`, then the top
/// five bits of each lane and the top six of green, packed as RGB565.
#[inline(always)]
fn pack_lanes(rb: u32, g: u32) -> u32 {
    let rb = rb + 0x0080_0080;
    let rb = rb + ((rb >> 8) & 0x00ff_00ff);
    let g = g + 128;
    let g = g + (g >> 8);
    (rb & 0xf800) | ((g >> 5) & 0x07e0) | (rb >> 27)
}

/// Source over destination at `a / 255`: equal to `blend_rgb565_branchless`
/// for every input, with red and blue sharing one multiply.
#[inline(always)]
pub(crate) fn blend(pixel: u32, source: Source, a: u32) -> u32 {
    let (rb, g) = expand(pixel);
    let inverse = 255 - a;
    pack_lanes(source.rb * a + rb * inverse, source.g * a + g * inverse)
}

/// An RGBA8888 texel, red in its low byte, without its alpha.
#[inline(always)]
pub(crate) fn pack_rgba8888(texel: u32) -> u32 {
    ((texel << 8) & 0xf800) | ((texel >> 5) & 0x07e0) | ((texel >> 19) & 0x1f)
}

/// Blend one straight-alpha RGBA8888 texel.
#[inline(always)]
pub(crate) fn blend_texel(pixel: &mut u16, texel: u32) {
    let a = texel >> 24;
    if a == 255 {
        *pixel = pack_rgba8888(texel) as u16;
    } else if a != 0 {
        *pixel = blend(u32::from(*pixel), Source::texel(texel), a) as u16;
    }
}

/// Blend straight-alpha RGBA8888 texels over a span.
pub(crate) fn blit_rgba8888(pixels: &mut [u16], texels: &[u32]) {
    #[cfg(pocket_simd_blend)]
    {
        let done = crate::span::blend_565(pixels, crate::span::rgba_bytes(texels));
        for (pixel, &texel) in pixels[done..].iter_mut().zip(&texels[done..]) {
            blend_texel(pixel, texel);
        }
    }
    #[cfg(not(pocket_simd_blend))]
    blit_rgba8888_with(pixels, texels, blend_texel);
}

/// Store pairs of opaque texels and pass every other texel to `blend`.
#[inline(always)]
pub(crate) fn blit_rgba8888_with(
    pixels: &mut [u16],
    texels: &[u32],
    blend: impl Fn(&mut u16, u32),
) {
    let count = pixels.len().min(texels.len());
    let mut pixel = pixels.as_mut_ptr();
    let mut texel = texels.as_ptr();
    // SAFETY: `pixel` and `texel` advance together over `count` elements, and
    // a pixel pair is written as a word at an aligned address.
    unsafe {
        let end = texel.add(count);
        if pixel as usize & 2 != 0 && texel < end {
            blend(&mut *pixel, *texel);
            pixel = pixel.add(1);
            texel = texel.add(1);
        }
        let pairs = texel.add((end.offset_from(texel) as usize) & !1);
        while texel < pairs {
            let (first, second) = (*texel, *texel.add(1));
            if first & second >= 0xff00_0000 {
                *pixel.cast::<u32>() = pair_word(pack_rgba8888(first), pack_rgba8888(second));
            } else {
                blend(&mut *pixel, first);
                blend(&mut *pixel.add(1), second);
            }
            pixel = pixel.add(2);
            texel = texel.add(2);
        }
        if texel < end {
            blend(&mut *pixel, *texel);
        }
    }
}

/// Blend the RGBA8888 colors `weight / 256` of the way from `top` to `bottom`
/// over a span, each channel rounded down.
pub(crate) fn blit_between(pixels: &mut [u16], top: &[u32], bottom: &[u32], weight: u32) {
    let inverse = 256 - weight;
    for ((pixel, &top), &bottom) in pixels.iter_mut().zip(top).zip(bottom) {
        let rb = (top & LANES) * inverse + (bottom & LANES) * weight;
        let ga = ((top >> 8) & LANES) * inverse + ((bottom >> 8) & LANES) * weight;
        if ga >= 0xff00_0000 {
            *pixel = ((rb & 0xf800) | ((ga >> 5) & 0x07e0) | (rb >> 27)) as u16;
        } else if ga >= 0x0100_0000 {
            let source = Source {
                rb: (rb >> 8) & LANES,
                g: (ga >> 8) & 0xff,
            };
            *pixel = blend(u32::from(*pixel), source, ga >> 24) as u16;
        }
    }
}

/// Store a row of an opaque color ramp. Channel `i` of pixel `n` is
/// `(at[i] + n * step[i]) / d`, at most 255, where `x / d` equals
/// `((x * magic) >> 32) >> shift`.
pub(crate) fn ramp(
    pixels: &mut [u16],
    [mut r, mut g, mut b]: [u32; 3],
    step: [u32; 3],
    magic: u32,
    shift: u32,
) {
    let (five, six) = (shift + 3, shift + 2);
    let high = |x: u32| ((u64::from(x) * u64::from(magic)) >> 32) as u32;
    for pixel in pixels {
        *pixel = (((high(r) >> five) << 11) | ((high(g) >> six) << 5) | (high(b) >> five)) as u16;
        r = r.wrapping_add(step[0]);
        g = g.wrapping_add(step[1]);
        b = b.wrapping_add(step[2]);
    }
}

/// How one translucent color blends over two pixels at once.
pub(crate) trait PairBlend {
    fn over(&self, pair: u32) -> u32;

    #[cfg(pocket_simd_blend)]
    #[inline(always)]
    fn exact_rgba(&self) -> Option<[u8; 4]> {
        None
    }
}

/// `div255(color * alpha + pixel * (255 - alpha))` per channel.
pub(crate) struct ExactPair {
    #[cfg(pocket_simd_blend)]
    rgba: [u8; 4],
    /// `color * alpha + 128` of each channel, once per pixel of the pair.
    red: u32,
    green: u32,
    blue: u32,
    inverse: u32,
}

impl PairBlend for ExactPair {
    #[cfg(pocket_simd_blend)]
    #[inline(always)]
    fn exact_rgba(&self) -> Option<[u8; 4]> {
        Some(self.rgba)
    }

    /// One channel of both pixels per word.
    #[inline(always)]
    fn over(&self, pair: u32) -> u32 {
        let mix = |channel: u32, color: u32| {
            let sum = channel * self.inverse + color;
            sum + ((sum >> 8) & 0x00ff_00ff)
        };
        let red = ((pair >> 8) & 0x00f8_00f8) | ((pair >> 13) & 0x0007_0007);
        let green = ((pair >> 3) & 0x00fc_00fc) | ((pair >> 9) & 0x0003_0003);
        let blue = ((pair << 3) & 0x00f8_00f8) | ((pair >> 2) & 0x0007_0007);
        (mix(red, self.red) & 0xf800_f800)
            | ((mix(green, self.green) & 0xfc00_fc00) >> 5)
            | ((mix(blue, self.blue) & 0xf800_f800) >> 11)
    }
}

/// Blends one translucent color over rows of pixels, two at a time. UI fills
/// cover flat backgrounds, so a pair that repeats reuses its result.
pub(crate) struct FillBlender<B> {
    color: B,
    /// The last pair `color` was blended over, and what it became.
    seen: u32,
    result: u32,
}

impl<B: PairBlend> FillBlender<B> {
    #[inline]
    pub fn with(color: B) -> Self {
        Self {
            seen: 0,
            result: color.over(0),
            color,
        }
    }

    #[inline(always)]
    fn over(&mut self, pair: u32) -> u32 {
        if pair != self.seen {
            self.seen = pair;
            self.result = self.color.over(pair);
        }
        self.result
    }

    /// Blend the pairs from `word` on that equal the last one, and return the
    /// first that does not.
    ///
    /// # Safety
    ///
    /// The pairs from `word` to `last` are valid for reads and writes.
    #[inline(always)]
    unsafe fn repeats(&self, mut word: *mut u32, last: *mut u32) -> *mut u32 {
        let (seen, result) = (self.seen, self.result);
        unsafe {
            while last.offset_from(word) >= 4 {
                let [a, b, c, d] = *word.cast::<[u32; 4]>();
                if a != seen || b != seen || c != seen || d != seen {
                    break;
                }
                *word.cast::<[u32; 4]>() = [result; 4];
                word = word.add(4);
            }
            while word < last && *word == seen {
                *word = result;
                word = word.add(1);
            }
        }
        word
    }

    /// Blend the pixel pairs from `word` to `last`.
    ///
    /// # Safety
    ///
    /// The pairs are valid for reads and writes.
    #[inline(always)]
    unsafe fn pairs(&mut self, mut word: *mut u32, last: *mut u32) {
        while word < last {
            unsafe {
                word = self.repeats(word, last);
                #[cfg(pocket_simd_blend)]
                if let Some(color) = self.color.exact_rgba() {
                    let len = last.offset_from(word) as usize * 2;
                    // Let the pair loop cache flat runs. For changing backgrounds
                    // each remaining word holds two contiguous, writable pixels.
                    if crate::span::can_fill_565(len) && *word != *word.add(1) {
                        let pixels = core::slice::from_raw_parts_mut(word.cast::<u16>(), len);
                        word = word.add(crate::span::fill_565(pixels, color) / 2);
                    }
                }
                while word < last && *word != self.seen {
                    *word = self.over(*word);
                    word = word.add(1);
                }
            }
        }
    }

    /// Call `pairs` with the first and past the last pixel pair of each row,
    /// and blend the pixels before and after them. Each is blended as a pair
    /// of itself: over a flat background that is the last pair.
    ///
    /// # Safety
    ///
    /// `at` is valid for reads and writes of `height` rows of `width` pixels,
    /// `stride` pixels apart.
    #[inline(always)]
    unsafe fn rows(
        &mut self,
        mut at: *mut u16,
        stride: usize,
        width: usize,
        height: usize,
        pairs: impl Fn(&mut Self, *mut u32, *mut u32),
    ) {
        for _ in 0..height {
            unsafe {
                let mut pixel = at;
                let end = at.add(width);
                if pixel as usize & 2 != 0 && pixel < end {
                    *pixel = self.over(u32::from(*pixel) * 0x0001_0001) as u16;
                    pixel = pixel.add(1);
                }
                let word = pixel.cast::<u32>();
                let last = word.add(end.offset_from(pixel) as usize / 2);
                pairs(self, word, last);
                let pixel = last.cast::<u16>();
                if pixel < end {
                    *pixel = self.over(u32::from(*pixel) * 0x0001_0001) as u16;
                }
            }
            at = at.wrapping_add(stride);
        }
    }

    /// Blend a rectangle.
    ///
    /// # Safety
    ///
    /// As for [`rows`](Self::rows).
    #[inline(never)]
    pub unsafe fn rect(&mut self, at: *mut u16, stride: usize, width: usize, height: usize) {
        // SAFETY: `rows` passes pairs of the rectangle.
        unsafe {
            self.rows(at, stride, width, height, |blender, word, last| {
                blender.pairs(word, last)
            })
        }
    }
}

impl FillBlender<ExactPair> {
    #[inline]
    pub fn new([r, g, b, a]: [u32; 4]) -> Self {
        let lanes = |channel: u32| (channel * a + 128) * 0x0001_0001;
        Self::with(ExactPair {
            #[cfg(pocket_simd_blend)]
            rgba: [r as u8, g as u8, b as u8, a as u8],
            red: lanes(r),
            green: lanes(g),
            blue: lanes(b),
            inverse: 255 - a,
        })
    }

    /// [`rect`](Self::rect) with `fast`, the same color, where the background
    /// changes from pair to pair. The first pair of a row, equal neighbours
    /// and the pair after them are blended exactly, so flat areas get one
    /// color and equal rows stay equal.
    ///
    /// # Safety
    ///
    /// As for [`rows`](Self::rows).
    #[inline(never)]
    pub unsafe fn rect_fast(
        mut self,
        at: *mut u16,
        stride: usize,
        width: usize,
        height: usize,
        fast: fast::Pair,
    ) {
        // SAFETY: `rows` passes pairs of the rectangle, and `word` stays
        // between them.
        unsafe {
            self.rows(at, stride, width, height, |blender, mut word, last| {
                while word < last {
                    let mut pair = *word;
                    *word = blender.over(pair);
                    word = word.add(1);
                    while word < last && *word != pair {
                        pair = *word;
                        *word = fast.over(pair);
                        word = word.add(1);
                    }
                    if word < last {
                        *word.sub(1) = blender.over(pair);
                        word = blender.repeats(word, last);
                    }
                }
            })
        }
    }
}

/// Pixels blended outside the remembered background before it is replaced.
const REKEY_MISSES: u32 = 24;

/// One color through 8-bit coverage, over any number of rectangles.
///
/// An opaque color draws glyphs and shapes, whose antialiased edges lie on a
/// flat background: `memo[coverage]` holds the blended pixel for the current
/// background. Zero marks an entry not computed yet, so a color that blends
/// to black is computed at each use.
///
/// A translucent color draws shadows, often over another shadow: the
/// background changes from pixel to pixel, and the same background and
/// coverage meet again along the edge. `pairs` holds recent ones.
pub(crate) struct CoverageBlender {
    rgba: [u32; 4],
    /// The pixel `memo` was computed over, or [`NO_BACKGROUND`].
    background: u32,
    misses: u32,
    /// One bit per entry of `memo` that is set.
    known: [u32; 8],
    memo: [u16; 256],
    /// [`pair_key`] and the blended pixel.
    pairs: [(u32, u32); PAIRS],
}

/// No 16-bit pixel equals it.
const NO_BACKGROUND: u32 = 0x1_0000;

/// Entries of `pairs`, a power of two.
const PAIRS: usize = 32;
/// No [`pair_key`] of nonzero coverage equals it.
const NO_PAIR: u32 = 0;

/// A pixel and the nonzero coverage blended over it.
#[inline(always)]
fn pair_key(pixel: u32, coverage: u32) -> u32 {
    pixel | (coverage << 16)
}

impl CoverageBlender {
    pub const fn new() -> Self {
        Self {
            rgba: [0; 4],
            background: NO_BACKGROUND,
            misses: 0,
            known: [0; 8],
            memo: [0; 256],
            pairs: [(NO_PAIR, 0); PAIRS],
        }
    }

    /// Blend this color from now on. Blended pixels are kept when the color
    /// is the one before it.
    #[inline]
    pub fn set_color(&mut self, rgba: [u32; 4]) {
        if self.rgba != rgba {
            self.rgba = rgba;
            self.background = NO_BACKGROUND;
            self.pairs = [(NO_PAIR, 0); PAIRS];
        }
    }

    /// Remember what the color blends to over `pixel` instead.
    #[cold]
    #[inline(never)]
    fn rekey(&mut self, pixel: u32) {
        for (group, known) in self.known.iter_mut().enumerate() {
            while *known != 0 {
                self.memo[group * 32 + known.trailing_zeros() as usize] = 0;
                *known &= *known - 1;
            }
        }
        self.background = pixel;
        self.misses = 0;
    }

    /// Blend up to four pixels `memo` does not answer, one coverage per byte
    /// of `coverage` from `pixel` on, and return the background it holds now.
    ///
    /// # Safety
    ///
    /// The pixels nonzero bytes select are valid for reads and writes.
    #[cold]
    #[inline(never)]
    unsafe fn miss(&mut self, mut pixel: *mut u16, mut coverage: u32) -> u32 {
        let [r, g, b, _] = self.rgba;
        let source = Source::new(r, g, b);
        while coverage != 0 {
            let c = coverage & 0xff;
            if c != 0 {
                let under = u32::from(unsafe { *pixel });
                let value = blend(under, source, c) as u16;
                unsafe { *pixel = value };
                if under != self.background {
                    self.misses += 1;
                    if self.background == NO_BACKGROUND || self.misses >= REKEY_MISSES {
                        self.rekey(under);
                    }
                }
                if under == self.background {
                    let index = c as usize & 255;
                    self.known[index / 32] |= 1 << (index % 32);
                    self.memo[index] = value;
                }
            }
            coverage >>= 8;
            pixel = pixel.wrapping_add(1);
        }
        self.background
    }

    /// Blend one rectangle of coverage.
    ///
    /// # Safety
    ///
    /// `at` is valid for reads and writes and `coverage` for reads of
    /// `height` rows of `width` elements, `stride` and `coverage_stride`
    /// elements apart.
    #[inline]
    pub unsafe fn rect(
        &mut self,
        mut at: *mut u16,
        stride: usize,
        mut coverage: *const u8,
        coverage_stride: usize,
        width: usize,
        mut height: usize,
    ) {
        unsafe {
            if coverage_stride == width && height > 1 {
                let (top, bottom) = blank_rows(coverage, width, height);
                at = at.wrapping_add(top * stride);
                coverage = coverage.wrapping_add(top * width);
                height = height.saturating_sub(top + bottom);
            }
            if self.rgba[3] >= 255 {
                self.opaque(at, stride, coverage, coverage_stride, width, height);
            } else {
                self.translucent(at, stride, coverage, coverage_stride, width, height);
            }
        }
    }

    /// [`rect`](Self::rect) for a translucent color.
    unsafe fn translucent(
        &mut self,
        mut at: *mut u16,
        stride: usize,
        mut coverage: *const u8,
        coverage_stride: usize,
        width: usize,
        height: usize,
    ) {
        let [r, g, b, alpha] = self.rgba;
        let source = Source::new(r, g, b);
        let (mut last, mut result) = (NO_PAIR, 0);
        for _ in 0..height {
            let (mut from, mut pixel) = (coverage, at);
            let end = coverage.wrapping_add(width);
            while from < end {
                // SAFETY: `from` and `pixel` advance together from the start
                // of their rows and are accessed before `end`; four aligned
                // coverage bytes are a valid `u32`.
                unsafe {
                    if from as usize & 3 == 0
                        && end as usize - from as usize >= 4
                        && from.cast::<u32>().read() == 0
                    {
                        from = from.wrapping_add(4);
                        pixel = pixel.wrapping_add(4);
                        continue;
                    }
                    let c = u32::from(*from);
                    if c != 0 {
                        let under = u32::from(*pixel);
                        let key = pair_key(under, c);
                        if key != last {
                            last = key;
                            let index = key.wrapping_mul(0x9e37_79b1) >> (32 - PAIRS.ilog2());
                            let pair = self.pairs.get_unchecked_mut(index as usize);
                            if pair.0 != key {
                                *pair = (key, blend(under, source, crate::div255(alpha * c)));
                            }
                            result = pair.1;
                        }
                        *pixel = result as u16;
                    }
                }
                from = from.wrapping_add(1);
                pixel = pixel.wrapping_add(1);
            }
            at = at.wrapping_add(stride);
            coverage = coverage.wrapping_add(coverage_stride);
        }
    }

    /// [`rect`](Self::rect) for an opaque color: full coverage stores it.
    unsafe fn opaque(
        &mut self,
        at: *mut u16,
        stride: usize,
        coverage: *const u8,
        coverage_stride: usize,
        width: usize,
        height: usize,
    ) {
        let [r, g, b, _] = self.rgba;
        let solid = crate::pack_rgb565(r, g, b);
        let mut background = self.background;
        // Blend `coverage` over `pixel`; false when `memo` has no answer.
        macro_rules! answered {
            ($pixel:expr, $coverage:expr) => {{
                let (pixel, coverage): (*mut u16, u32) = ($pixel, $coverage);
                if coverage == 255 {
                    *pixel = solid;
                    true
                } else {
                    let value = *self.memo.get_unchecked(coverage as usize);
                    let answered = value != 0 && u32::from(*pixel) == background;
                    if answered {
                        *pixel = value;
                    }
                    answered
                }
            }};
        }
        let (mut from, mut pixel) = (coverage, at);
        macro_rules! byte {
            () => {
                let coverage = u32::from(*from);
                if coverage != 0 && !answered!(pixel, coverage) {
                    background = self.miss(pixel, coverage);
                }
                from = from.wrapping_add(1);
                pixel = pixel.wrapping_add(1);
            };
        }
        for _ in 0..height {
            let end = from.wrapping_add(width);
            // SAFETY: `from` and `pixel` advance together from the start of
            // their rows and are accessed before `end`. `memo` has an entry
            // for every 8-bit coverage, and four aligned coverage bytes are
            // a valid `u32`.
            unsafe {
                while from as usize & 3 != 0 && from < end {
                    byte!();
                }
                let last_word = end.wrapping_sub(end as usize & 3);
                while from < last_word {
                    let word = u32::from_le(from.cast::<u32>().read());
                    if word != 0 {
                        let mut missed = 0;
                        macro_rules! lane {
                            ($lane:literal, $coverage:expr) => {
                                let coverage = $coverage;
                                if coverage != 0 && !answered!(pixel.add($lane), coverage) {
                                    missed |= coverage << ($lane * 8);
                                }
                            };
                        }
                        lane!(0, word & 0xff);
                        lane!(1, (word >> 8) & 0xff);
                        lane!(2, (word >> 16) & 0xff);
                        lane!(3, word >> 24);
                        if missed != 0 {
                            background = self.miss(pixel, missed);
                        }
                    }
                    from = from.wrapping_add(4);
                    pixel = pixel.wrapping_add(4);
                }
                while from < end {
                    byte!();
                }
            }
            from = from.wrapping_add(coverage_stride.wrapping_sub(width));
            pixel = pixel.wrapping_add(stride.wrapping_sub(width));
        }
    }
}

/// Rows without coverage at the top and at the bottom of `height` rows of
/// `width` contiguous bytes. Glyph cells are half blank; rows that share a
/// word with a covered one are not counted.
///
/// # Safety
///
/// The rows are valid for reads.
unsafe fn blank_rows(coverage: *const u8, width: usize, height: usize) -> (usize, usize) {
    // SAFETY: every byte and word read lies between `coverage` and `end`.
    unsafe {
        let blank = |mut at: *const u8, to: *const u8| {
            while at < to && *at == 0 {
                at = at.add(1);
            }
            at >= to
        };
        let end = coverage.add(width * height);
        let first = coverage.wrapping_add(coverage.align_offset(4));
        let last = end.wrapping_sub(end as usize & 3);
        if first >= last {
            return (0, 0);
        }
        let mut from = first.cast::<u32>();
        let mut to = last.cast::<u32>();
        let mut rows = (0, 0);
        if blank(coverage, first) {
            while from < to && *from == 0 {
                from = from.add(1);
            }
            rows.0 = (from as usize - coverage as usize) / width;
        }
        if blank(last, end) {
            while from < to && *to.sub(1) == 0 {
                to = to.sub(1);
            }
            rows.1 = (end as usize - to as usize) / width;
        }
        rows
    }
}
