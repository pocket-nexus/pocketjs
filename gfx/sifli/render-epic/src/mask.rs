//! CPU construction of A8 coverage for glyph runs and alpha-only textures.
//! The formulas match the core rasterizer's coverage and sampling so a
//! hardware A8 blend reproduces the software result: every source pixel
//! lands as `composite_mask(below, (coverage * alpha + 127) / 255)`.
//!
//! Coverage goes into a [`Canvas`], a window of a scratch plane. Whole rows
//! move in four-byte words, because most words are blank, solid, or land on
//! blank coverage.

use core::ops::Range;

use alloc::vec::Vec;

use pocket_drivers::{FontView, TexView};
use pocket_raster::{coverage_index, linear_sample_coordinates};
use pocket_render::glyph_pages::composite_mask;
use pocket_spec as spec;

use crate::geom::{wh, xy, Point, Rect};

/// Window rows that received coverage.
#[derive(Default)]
pub struct Rows([u32; Rows::MAX as usize / 32]);

impl Rows {
    /// Rows one window may have.
    pub const MAX: u32 = 512;

    #[inline]
    pub fn insert(&mut self, row: u32) {
        self.0[row as usize / 32] |= 1 << (row % 32);
    }

    /// The first covered rows at or after `from`, continued across at most
    /// `gap` blank rows at a time.
    pub fn next(&self, from: u32, gap: u32) -> Option<Range<u32>> {
        let start = self.find(from, true)?;
        let mut end = self.find(start, false).unwrap_or(Self::MAX);
        while let Some(more) = self.find(end, true).filter(|more| more - end <= gap) {
            end = self.find(more, false).unwrap_or(Self::MAX);
        }
        Some(start..end)
    }

    /// The first row at or after `from` that is covered or blank.
    fn find(&self, from: u32, covered: bool) -> Option<u32> {
        let mut index = from as usize / 32;
        let mut keep = u32::MAX << (from % 32);
        while let Some(&bits) = self.0.get(index) {
            let hits = if covered { bits } else { !bits } & keep;
            if hits != 0 {
                return Some(index as u32 * 32 + hits.trailing_zeros());
            }
            keep = u32::MAX;
            index += 1;
        }
        None
    }
}

/// Coverage under construction: byte 0 of `bytes` covers the top-left pixel
/// of `window`, and rows are `stride` bytes apart.
pub struct Canvas<'a> {
    pub bytes: &'a mut [u8],
    pub stride: usize,
    /// Physical target pixels, at most [`Rows::MAX`] rows.
    pub window: Rect,
    pub rows: Rows,
}

impl Canvas<'_> {
    pub fn clear(&mut self) {
        self.bytes.fill(0);
    }

    /// Cover the whole window with `value`.
    pub fn fill(&mut self, value: u8) {
        self.bytes.fill(value);
        (0..self.window.h).for_each(|row| self.rows.insert(row));
    }

    /// The part of the columns `x0..x1` and rows `y0..y1` inside the window.
    fn visible(&self, x: [i32; 2], y: [i32; 2]) -> Option<(Range<i32>, Range<i32>)> {
        let Rect {
            x: left,
            y: top,
            w,
            h,
        } = self.window;
        let x = x[0].max(left as i32)..x[1].min((left + w) as i32);
        let y = y[0].max(top as i32)..y[1].min((top + h) as i32);
        (!x.is_empty() && !y.is_empty()).then_some((x, y))
    }

    /// The bytes of the target columns `x` in target row `y`.
    #[inline(always)]
    fn row(&mut self, x: &Range<i32>, y: i32) -> &mut [u8] {
        let start = (y as usize - self.window.y as usize) * self.stride
            + (x.start as usize - self.window.x as usize);
        &mut self.bytes[start..start + x.len()]
    }

    #[inline(always)]
    fn covered(&mut self, y: i32) {
        self.rows.insert(y as u32 - self.window.y);
    }
}

/// `(v * alpha + 127) / 255` for the four bytes of `word`.
#[inline(always)]
fn scale_word(word: u32, alpha: u32) -> u32 {
    let pair = |bytes: u32| {
        let t = (bytes & 0x00ff_00ff) * alpha + 0x0080_0080;
        (t + ((t >> 8) & 0x00ff_00ff)) >> 8
    };
    (pair(word) & 0x00ff_00ff) | ((pair(word >> 8) & 0x00ff_00ff) << 8)
}

/// [`composite_mask`] on four bytes at once. Most words land on blank
/// coverage, so callers store those themselves.
#[inline(never)]
fn composite_word(below: u32, source: u32) -> u32 {
    // The top bit of every byte that is not 0.
    let marks = |word: u32| (((word & 0x7f7f_7f7f) + 0x7f7f_7f7f) | word) & 0x8080_8080;
    if marks(below) & marks(source) == 0 {
        return below | source;
    }
    if source == u32::MAX {
        return source;
    }
    let mut bytes = below.to_le_bytes();
    for (below, source) in bytes.iter_mut().zip(source.to_le_bytes()) {
        composite_mask(below, source);
    }
    u32::from_le_bytes(bytes)
}

/// Composite a row of source coverage, right to left when `MIRROR`. `SOLID`
/// stands for an `alpha` of 255. True when the row holds any coverage.
#[inline(always)]
fn composite_row<const MIRROR: bool, const SOLID: bool>(
    row: &mut [u8],
    source: &[u8],
    alpha: u32,
) -> bool {
    let length = row.len();
    // Bytes in target order, the leftmost lowest.
    let word = |bytes: &[u8; 4]| {
        if MIRROR {
            u32::from_be_bytes(*bytes)
        } else {
            u32::from_le_bytes(*bytes)
        }
    };
    let put = |below: &mut [u8; 4], source: u32| {
        if source != 0 {
            let source = if SOLID {
                source
            } else {
                scale_word(source, alpha)
            };
            let covered = u32::from_le_bytes(*below);
            *below = if covered == 0 {
                source
            } else {
                composite_word(covered, source)
            }
            .to_le_bytes();
        }
    };
    let rest = length % 4;
    let mut any = 0;
    let words = row.as_chunks_mut::<4>().0.iter_mut();
    if MIRROR {
        for (below, source) in words.zip(source.as_rchunks::<4>().1.iter().rev()) {
            let source = word(source);
            any |= source;
            put(below, source);
        }
    } else {
        for (below, source) in words.zip(source.as_chunks::<4>().0) {
            let source = word(source);
            any |= source;
            put(below, source);
        }
    }
    if rest == 0 {
        return any != 0;
    }
    let last = if MIRROR {
        source.first_chunk::<4>()
    } else {
        source.last_chunk::<4>()
    };
    if let (Some(below), Some(source)) = (row.last_chunk_mut::<4>(), last) {
        // The word begins on finished pixels: no coverage leaves them alone.
        let source = word(source) & (u32::MAX << (8 * (4 - rest)));
        any |= source;
        put(below, source);
        return any != 0;
    }
    for (x, below) in row.iter_mut().enumerate() {
        let source = source[if MIRROR { length - 1 - x } else { x }] as u32;
        any |= source;
        composite_mask(below, ((source * alpha + 127) / 255) as u8);
    }
    any != 0
}

/// Composite glyph rows that have one source byte per pixel, `pitch` bytes
/// apart, into the target columns `x` from row `y` down.
#[inline(never)]
fn composite_rows<const SOLID: bool>(
    canvas: &mut Canvas<'_>,
    x: Range<i32>,
    y: i32,
    mut source: &[u8],
    pitch: usize,
    alpha: u32,
) {
    let first = y as u32 - canvas.window.y;
    let left = x.start as usize - canvas.window.x as usize;
    let (stride, width) = (canvas.stride, x.len());
    let mut target = &mut canvas.bytes[first as usize * stride + left..];
    for row in first.. {
        if composite_row::<false, SOLID>(&mut target[..width], &source[..width], alpha) {
            canvas.rows.insert(row);
        }
        if source.len() <= pitch {
            break;
        }
        source = &source[pitch..];
        target = &mut target[stride..];
    }
}

/// The box of a glyph cell that holds its coverage, widened to whole words
/// where the cell has room. Empty for a blank glyph.
#[derive(Clone, Copy, Default)]
struct Ink {
    revision: u64,
    /// Font and glyph id, 0 in a free entry.
    glyph: u32,
    /// Where the pool holds the rows of the box, or [`Ink::IN_ATLAS`].
    at: u32,
    x: u16,
    y: u16,
    w: u16,
    h: u16,
}

impl Ink {
    const IN_ATLAS: u32 = u32::MAX;

    /// The box of a cell with rows of `pitch` bytes.
    fn measure(cell: &[u8], pitch: usize) -> Self {
        let (mut left, mut right) = (pitch, 0);
        let (mut top, mut bottom) = (0, 0);
        for (y, row) in cell.chunks_exact(pitch).enumerate() {
            let Some(first) = row.iter().position(|&coverage| coverage != 0) else {
                continue;
            };
            let last = row.iter().rposition(|&coverage| coverage != 0);
            left = left.min(first);
            right = right.max(last.unwrap_or(first) + 1);
            if bottom == 0 {
                top = y;
            }
            bottom = y + 1;
        }
        if bottom == 0 {
            return Self::default();
        }
        let w = (right - left).next_multiple_of(4).min(pitch);
        Self {
            x: left.min(pitch - w) as u16,
            y: top as u16,
            w: w as u16,
            h: (bottom - top) as u16,
            ..Self::default()
        }
    }
}

/// The ink of drawn glyphs in RAM: a font atlas may lie in flash, and most of
/// a cell is blank. A full cache leaves further glyphs in the atlas, and after
/// [`InkCache::LOST`] of them forgets everything.
#[derive(Default)]
pub struct InkCache {
    /// Open addressing with linear probing, at most half full.
    table: Vec<Ink>,
    used: usize,
    /// Glyphs drawn from the atlas because the cache was full.
    lost: usize,
    /// The boxes, rows tightly packed. A box begins at a multiple of four.
    pool: Vec<u8>,
    /// The heap had no room for the storage.
    refused: bool,
}

impl InkCache {
    /// Bytes of the pool. A larger box than an eighth of it stays in the atlas.
    const POOL: usize = 32 * 1024;
    /// Half of them hold a pool of 12 pixel ideographs, about 130 bytes each.
    const ENTRIES: usize = 512;
    /// Several screens of text. Keeping a glyph costs more than drawing it
    /// from the atlas, so a screen that does not fit must not refill the cache
    /// in every frame.
    const LOST: usize = 1024;

    /// The box of a glyph in its cell, and its rows. `None` when they stay in
    /// the atlas. `cell` is the cell, `pitch` bytes per row, of a glyph that is
    /// not in the cache.
    fn get<'a>(
        &mut self,
        revision: u64,
        glyph: u32,
        pitch: usize,
        cell: impl FnOnce() -> &'a [u8],
    ) -> Option<(Rect, &[u8])> {
        if self.table.is_empty() && !self.reserve() {
            return None;
        }
        let mut index = Self::home(revision, glyph);
        loop {
            let ink = &self.table[index];
            if ink.glyph == glyph && ink.revision == revision {
                break;
            }
            if ink.glyph == 0 {
                let cell = cell();
                // The most that the glyph takes from the pool.
                let size = cell.len().min(Self::POOL / 8);
                if self.used == Self::ENTRIES / 2 || self.pool.len() + size > Self::POOL {
                    if self.lost < Self::LOST {
                        self.lost += 1;
                        return None;
                    }
                    self.forget();
                    index = Self::home(revision, glyph);
                }
                self.keep(index, revision, glyph, pitch, cell);
                break;
            }
            index = (index + 1) % Self::ENTRIES;
        }
        let ink = &self.table[index];
        if ink.at == Ink::IN_ATLAS {
            return None;
        }
        let part = Rect {
            x: ink.x as u32,
            y: ink.y as u32,
            w: ink.w as u32,
            h: ink.h as u32,
        };
        let at = ink.at as usize;
        Some((part, &self.pool[at..at + part.area() as usize]))
    }

    /// The entry where the search for a glyph begins.
    fn home(revision: u64, glyph: u32) -> usize {
        let key = glyph ^ (revision as u32).rotate_left(20);
        (key.wrapping_mul(0x9e37_79b9) >> (32 - Self::ENTRIES.trailing_zeros())) as usize
    }

    /// Take the storage from the heap. One refusal is final.
    #[cold]
    fn reserve(&mut self) -> bool {
        if self.refused {
            return false;
        }
        self.refused = self.pool.try_reserve_exact(Self::POOL).is_err()
            || self.table.try_reserve_exact(Self::ENTRIES).is_err();
        if self.refused {
            *self = Self {
                refused: true,
                ..Self::default()
            };
            return false;
        }
        self.table.resize(Self::ENTRIES, Ink::default());
        true
    }

    #[cold]
    fn forget(&mut self) {
        self.table.fill(Ink::default());
        self.used = 0;
        self.lost = 0;
        self.pool.clear();
    }

    /// Keep a glyph in the free entry `index`.
    #[inline(never)]
    fn keep(&mut self, index: usize, revision: u64, glyph: u32, pitch: usize, cell: &[u8]) {
        let mut ink = Ink::measure(cell, pitch);
        let (x, w) = (ink.x as usize, ink.w as usize);
        if w * ink.h as usize > Self::POOL / 8 {
            ink.at = Ink::IN_ATLAS;
        } else {
            ink.at = self.pool.len() as u32;
            let rows = cell.chunks_exact(pitch).skip(ink.y as usize);
            for row in rows.take(ink.h as usize) {
                self.pool.extend_from_slice(&row[x..x + w]);
            }
            self.pool.resize(self.pool.len().next_multiple_of(4), 0);
        }
        self.used += 1;
        self.table[index] = Ink {
            revision,
            glyph,
            ..ink
        };
    }
}

/// One GLYPH_RUN: the atlas coverage of its glyphs, placed at `scale`.
pub struct GlyphRun<'a> {
    atlas: FontView<'a>,
    /// Version of the atlas. `None` keeps its glyphs out of the cache.
    revision: Option<u64>,
    slot: u8,
    glyphs: &'a [u32],
    scale: i32,
    /// The run color's alpha, folded into the coverage.
    alpha: u32,
}

impl<'a> GlyphRun<'a> {
    pub fn new(
        atlas: FontView<'a>,
        revision: Option<u64>,
        op: &'a [u32],
        scale: u32,
        alpha: u32,
    ) -> Self {
        Self {
            atlas,
            revision,
            slot: op[1] as u8,
            glyphs: &op[3..],
            scale: scale as i32,
            alpha,
        }
    }

    /// The atlas column of every physical cell column. Empty when they are
    /// equal.
    pub fn columns(&self, out: &mut Vec<u16>) {
        let (scale, density) = (self.scale, self.atlas.raster_density as i32);
        out.clear();
        if density != scale {
            let width = self.atlas.coverage_width() as i32;
            let pixels = 0..self.atlas.cell_w as i32 * scale;
            out.extend(pixels.map(|x| coverage_index(x, scale, density, width) as u16));
        }
    }

    /// The glyphs the atlas holds, and the physical corners of their cells.
    fn placed(&self) -> impl Iterator<Item = (u16, i32, i32)> + 'a {
        let (scale, count) = (self.scale, self.atlas.glyph_count);
        let glyphs = self.glyphs.as_chunks::<2>().0.iter();
        glyphs.filter_map(move |glyph| {
            let gid = (glyph[1] & 0xffff) as u16;
            let (left, top) = xy(glyph[0]);
            (gid < count).then_some((gid, left * scale, top * scale))
        })
    }

    /// Composite the glyphs that reach into the canvas. `columns` comes from
    /// [`Self::columns`].
    pub fn compose(&self, columns: &[u16], inks: &mut InkCache, canvas: &mut Canvas<'_>) {
        let atlas = &self.atlas;
        let scale = self.scale;
        let density = atlas.raster_density as i32;
        if density == scale {
            return self.compose_ink(inks, canvas);
        }
        let height = atlas.coverage_height() as i32;
        let (cell_w, cell_h) = (atlas.cell_w as i32 * scale, atlas.cell_h as i32 * scale);
        let bytes_per_row = atlas.bytes_per_row();
        for (gid, left, top) in self.placed() {
            let Some((x, y)) = canvas.visible([left, left + cell_w], [top, top + cell_h]) else {
                continue;
            };
            let rows = atlas.glyph_rows(gid);
            let columns = &columns[(x.start - left) as usize..(x.end - left) as usize];
            for y in y {
                let from = coverage_index(y - top, scale, density, height) * bytes_per_row;
                let source = &rows[from..from + bytes_per_row];
                let mut any = 0;
                for (below, &column) in canvas.row(&x, y).iter_mut().zip(columns) {
                    let coverage = source[column as usize];
                    if coverage != 0 {
                        any |= coverage;
                        let coverage = (coverage as u32 * self.alpha + 127) / 255;
                        composite_mask(below, coverage as u8);
                    }
                }
                if any != 0 {
                    canvas.covered(y);
                }
            }
        }
    }

    /// [`Self::compose`] for an atlas with one byte per physical pixel.
    fn compose_ink(&self, inks: &mut InkCache, canvas: &mut Canvas<'_>) {
        let atlas = &self.atlas;
        let whole = Rect {
            x: 0,
            y: 0,
            w: atlas.coverage_width(),
            h: atlas.coverage_height(),
        };
        let revision = self
            .revision
            .filter(|_| whole.w.max(whole.h) <= u16::MAX as u32);
        let font = 1 << 24 | (self.slot as u32) << 16;
        let bytes_per_row = atlas.bytes_per_row();
        let composite = if self.alpha == 255 {
            composite_rows::<true>
        } else {
            composite_rows::<false>
        };
        for (gid, left, top) in self.placed() {
            let visible = |part: Rect| {
                let (left, top) = (left + part.x as i32, top + part.y as i32);
                canvas.visible([left, left + part.w as i32], [top, top + part.h as i32])
            };
            if visible(whole).is_none() {
                continue;
            }
            let ink = revision.and_then(|revision| {
                inks.get(revision, font | gid as u32, bytes_per_row, || {
                    atlas.glyph_rows(gid)
                })
            });
            let part = ink.map_or(whole, |(part, _)| part);
            let Some((x, y)) = visible(part) else {
                continue;
            };
            let (rows, pitch) = match ink {
                Some((_, rows)) => (rows, part.w as usize),
                None => (atlas.glyph_rows(gid), bytes_per_row),
            };
            let (left, top) = (left + part.x as i32, top + part.y as i32);
            let row = |y: i32| (y - top) as usize * pitch;
            let source =
                row(y.start) + (x.start - left) as usize..row(y.end - 1) + (x.end - left) as usize;
            composite(canvas, x, y.start, &rows[source], pitch, self.alpha);
        }
    }
}

/// Append the alpha of the texels `x` in texture row `y`.
fn push_alpha(view: &TexView<'_>, y: usize, x: Range<usize>, out: &mut Vec<u8>) {
    let texels = y * view.w as usize + x.start..y * view.w as usize + x.end;
    match view.format {
        spec::tex_format::RGBA8 => {
            let pixels = &view.pixels[texels.start * 4..texels.end * 4];
            out.extend(pixels.as_chunks::<4>().0.iter().map(|texel| texel[3]));
        }
        spec::tex_format::ABGR4444 => {
            let pixels = &view.pixels[texels.start * 2..texels.end * 2];
            // The upper half of a texel's second byte.
            out.extend(pixels.as_chunks::<2>().0.iter().map(|t| (t[1] >> 4) * 17));
        }
        spec::tex_format::INDEXED8 => {
            let alpha = |index: u8| view.palette.map_or(0, |p| p[index as usize * 4 + 3]);
            out.extend(view.pixels[texels].iter().map(|&index| alpha(index)));
        }
        _ => out.resize(out.len() + texels.len(), 0),
    }
}

/// The alpha of a whole texture, one byte per texel; `out` starts empty.
pub fn pack_alpha(view: &TexView<'_>, out: &mut Vec<u8>) {
    for y in 0..view.h as usize {
        push_alpha(view, y, 0..view.w as usize, out);
    }
}

/// What decides the texels a row or column of pixels samples.
#[derive(Clone, Copy, PartialEq, Eq)]
struct AxisKey {
    /// Bits of the texture coordinates at both edges of the quad.
    edges: [u32; 2],
    /// Physical pixels between the edges.
    pixels: u32,
    /// Texels the coordinates 0 to 1 span.
    texels: u32,
    linear: bool,
}

/// The texels one pixel samples along an axis, `fraction` / 256 of the way
/// from `texel` to `next`.
#[derive(Clone, Copy)]
struct Sample {
    texel: u16,
    next: u16,
    fraction: u16,
}

/// One texel per pixel, or a mix.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    Forward,
    Backward,
    Mixed,
}

struct Axis {
    key: AxisKey,
    /// The pixels evaluated, counted from the quad's edge.
    range: Range<u32>,
    /// The texels they sample.
    span: Range<usize>,
    step: Step,
    samples: Vec<Sample>,
    /// The lookup that last returned this axis.
    used: u32,
}

/// Axes remembered across quads and frames: the corners of a card share two
/// per direction, and evaluating one costs more than compositing a row.
#[derive(Default)]
struct Axes {
    entries: Vec<Axis>,
    lookups: u32,
}

impl Axes {
    const ENTRIES: usize = 8;
    /// A longer quad evaluates the pixels a window needs.
    const WHOLE: u32 = 256;

    /// Index of the axis for `key` that holds the pixels `range`. The axis of
    /// the previous lookup stays.
    fn find(&mut self, key: AxisKey, range: Range<u32>) -> usize {
        self.lookups = self.lookups.wrapping_add(1);
        let lookup = self.lookups;
        if let Some(index) = self.entries.iter().position(|axis| {
            axis.key == key && axis.range.start <= range.start && axis.range.end >= range.end
        }) {
            self.entries[index].used = lookup;
            return index;
        }
        let index = if self.entries.len() < Self::ENTRIES {
            self.entries.push(Axis {
                key,
                range: 0..0,
                span: 0..0,
                step: Step::Mixed,
                samples: Vec::new(),
                used: lookup,
            });
            self.entries.len() - 1
        } else {
            (0..Self::ENTRIES)
                .max_by_key(|&index| lookup.wrapping_sub(self.entries[index].used))
                .unwrap_or(0)
        };
        let axis = &mut self.entries[index];
        axis.key = key;
        axis.used = lookup;
        axis.range = if key.pixels <= Self::WHOLE {
            0..key.pixels
        } else {
            range
        };
        axis.evaluate();
        index
    }
}

impl Axis {
    /// The core rasterizer's sampling along one axis.
    fn evaluate(&mut self) {
        let AxisKey {
            edges,
            pixels,
            texels,
            linear,
        } = self.key;
        let [from, to] = edges.map(f32::from_bits);
        self.samples.clear();
        self.samples.extend(self.range.clone().map(|pixel| {
            let at = from + (to - from) * (pixel as i32 as f32 + 0.5) / pixels as i32 as f32;
            if linear {
                if let Some(sample) = linear_sample_coordinates(texels, 1, at, 0.0) {
                    return Sample {
                        texel: sample.x0 as u16,
                        next: sample.x1 as u16,
                        fraction: sample.fx as u16,
                    };
                }
            }
            let texel = ((at * texels as f32) as i32).clamp(0, texels as i32 - 1) as u16;
            Sample {
                texel,
                next: texel,
                fraction: 0,
            }
        }));
        let samples = &self.samples;
        let first = samples.iter().map(|sample| sample.texel).min();
        let last = samples.iter().map(|sample| sample.next).max();
        self.span = first.unwrap_or(0) as usize..last.unwrap_or(0) as usize + 1;
        let advances = |step: i32| {
            samples.iter().all(|sample| sample.fraction == 0)
                && samples
                    .windows(2)
                    .all(|pair| pair[0].texel as i32 + step == pair[1].texel as i32)
        };
        self.step = if advances(1) {
            Step::Forward
        } else if advances(-1) {
            Step::Backward
        } else {
            Step::Mixed
        };
    }

    fn samples(&self, range: Range<u32>) -> &[Sample] {
        let start = self.range.start;
        &self.samples[(range.start - start) as usize..(range.end - start) as usize]
    }
}

/// Storage the composers keep between frames.
#[derive(Default)]
pub struct QuadCache {
    axes: Axes,
    /// Alpha read from textures without a packed copy.
    lines: [Vec<u8>; 2],
}

/// The coverage of one texture: its texels, and their alpha when a packed
/// copy exists.
#[derive(Clone, Copy)]
pub struct Coverage<'a> {
    pub view: TexView<'a>,
    pub packed: Option<&'a [u8]>,
}

impl Coverage<'_> {
    /// The alpha of the texels `x` in row `y`.
    #[inline(always)]
    fn line<'a>(&'a self, y: u16, x: &Range<usize>, buffer: &'a mut Vec<u8>) -> &'a [u8] {
        if let Some(packed) = self.packed {
            let row = y as usize * self.view.w as usize;
            return &packed[row + x.start..row + x.end];
        }
        buffer.clear();
        push_alpha(&self.view, y as usize, x.clone(), buffer);
        buffer
    }

    /// Composite the alpha of one TEX_QUAD, times `alpha`, into the canvas.
    pub fn compose(
        &self,
        op: &[u32],
        scale: u32,
        alpha: u32,
        cache: &mut QuadCache,
        canvas: &mut Canvas<'_>,
    ) {
        let view = &self.view;
        let scale = scale as i32;
        let (left, top) = xy(op[2]);
        let (left, top) = (left * scale, top * scale);
        let (w, h) = wh(op[3]);
        let (w, h) = (w * scale, h * scale);
        let Some((x, y)) = canvas.visible([left, left + w], [top, top + h]) else {
            return;
        };
        if view.w == 0 || view.h == 0 {
            return;
        }
        let key = |edges, pixels: i32, texels| AxisKey {
            edges,
            pixels: pixels as u32,
            texels,
            linear: view.linear,
        };
        let QuadCache { axes, lines } = cache;
        let across = (x.start - left) as u32..(x.end - left) as u32;
        let down = (y.start - top) as u32..(y.end - top) as u32;
        let columns = axes.find(key([op[4], op[6]], w, view.w), across.clone());
        let rows = axes.find(key([op[5], op[7]], h, view.h), down.clone());
        let Axis { step, ref span, .. } = axes.entries[columns];
        let columns = axes.entries[columns].samples(across);
        let rows = axes.entries[rows].samples(down);
        let [upper, lower] = lines;
        if step != Step::Mixed && rows.iter().all(|row| row.fraction == 0) {
            let leftmost = columns[0].texel.min(columns[columns.len() - 1].texel) as usize;
            let span = leftmost..leftmost + columns.len();
            for (row, y) in rows.iter().zip(y) {
                let line = self.line(row.texel, &span, upper);
                let target = canvas.row(&x, y);
                let any = match (step, alpha) {
                    (Step::Forward, 255) => composite_row::<false, true>(target, line, 255),
                    (Step::Forward, _) => composite_row::<false, false>(target, line, alpha),
                    (_, 255) => composite_row::<true, true>(target, line, 255),
                    _ => composite_row::<true, false>(target, line, alpha),
                };
                if any {
                    canvas.covered(y);
                }
            }
            return;
        }
        let mix = |a: u32, b: u32, fraction: u32| (a * (256 - fraction) + b * fraction) >> 8;
        for (row, y) in rows.iter().zip(y) {
            let above = self.line(row.texel, span, upper);
            let below = if row.fraction == 0 {
                above
            } else {
                self.line(row.next, span, lower)
            };
            let mut any = 0;
            for (target, column) in canvas.row(&x, y).iter_mut().zip(columns) {
                let (a, b) = (
                    column.texel as usize - span.start,
                    column.next as usize - span.start,
                );
                let fraction = column.fraction as u32;
                let sample = mix(
                    mix(above[a] as u32, above[b] as u32, fraction),
                    mix(below[a] as u32, below[b] as u32, fraction),
                    row.fraction as u32,
                );
                if sample != 0 {
                    any |= sample;
                    composite_mask(target, ((sample * alpha + 127) / 255) as u8);
                }
            }
            if any != 0 {
                canvas.covered(y);
            }
        }
    }
}

/// Newton's square root: this crate has no float library.
fn sqrt(value: f32) -> f32 {
    let mut root = f32::from_bits((value.to_bits() >> 1) + 0x1fc0_0000);
    for _ in 0..3 {
        root = 0.5 * (root + value / root);
    }
    root
}

/// The smallest integer at or above `value`, 0 below zero.
fn ceil(value: f32) -> usize {
    let whole = value as usize;
    whole + usize::from((whole as f32) < value)
}

/// The half-planes of a convex quad, each as the distance inside its edge in
/// physical pixels at a pixel centre.
pub struct QuadEdges([[f32; 3]; 4]);

impl QuadEdges {
    pub fn new(quad: [Point; 4]) -> Self {
        let mut edges = [[0.0; 3]; 4];
        let area: i64 = (0..4)
            .map(|i| {
                let (a, b) = (quad[i], quad[(i + 1) & 3]);
                a.x as i64 * b.y as i64 - b.x as i64 * a.y as i64
            })
            .sum();
        let sign = if area < 0 { -1.0 } else { 1.0 };
        for (i, edge) in edges.iter_mut().enumerate() {
            let (a, b) = (quad[i], quad[(i + 1) & 3]);
            let (nx, ny) = ((a.y - b.y) as f32 * sign, (b.x - a.x) as f32 * sign);
            let length = sqrt(nx * nx + ny * ny).max(1.0);
            let (nx, ny) = (nx / length, ny / length);
            // The distance of centre (x + 0.5, y + 0.5) from the line.
            *edge = [nx, ny, (0.5 - a.x as f32) * nx + (0.5 - a.y as f32) * ny];
        }
        Self(edges)
    }

    /// Write the coverage of the canvas times `alpha`. An edge pixel's
    /// coverage is its distance inside the edge, so the quad is antialiased.
    pub fn compose(&self, alpha: u8, canvas: &mut Canvas<'_>) {
        let Canvas {
            bytes,
            stride,
            window,
            rows,
        } = canvas;
        for (y, row) in (0..window.h).zip(bytes.chunks_mut(*stride)) {
            let py = (window.y + y) as f32;
            let row = &mut row[..window.w as usize];
            // Pixels [lo, hi) touch every edge's half-plane; [full0, full1)
            // lie half a pixel inside all of them.
            let (mut lo, mut hi) = (0.0f32, window.w as f32);
            let (mut full0, mut full1) = (0.0f32, window.w as f32);
            let mut outside = false;
            for [nx, ny, c] in self.0 {
                let at = nx * window.x as f32 + ny * py + c;
                if nx.abs() < 1e-6 {
                    outside |= at <= -0.5;
                    if at < 0.5 {
                        full1 = 0.0;
                    }
                } else if nx > 0.0 {
                    lo = lo.max((-0.5 - at) / nx);
                    full0 = full0.max((0.5 - at) / nx);
                } else {
                    hi = hi.min((-0.5 - at) / nx);
                    full1 = full1.min((0.5 - at) / nx);
                }
            }
            row.fill(0);
            if outside || lo >= hi {
                continue;
            }
            rows.insert(y);
            let first = lo.max(0.0) as usize;
            let last = ceil(hi).min(window.w as usize);
            let solid_start = ceil(full0);
            let solid_end = if full1 < 0.0 { 0 } else { full1 as usize + 1 }.min(last);
            let solid = solid_start..solid_end.max(solid_start);
            for x in (first..last).filter(|x| !solid.contains(x)) {
                let px = (window.x as usize + x) as f32;
                let inside = self
                    .0
                    .iter()
                    .map(|[nx, ny, c]| nx * px + ny * py + c)
                    .fold(f32::INFINITY, f32::min);
                let coverage = (inside + 0.5).clamp(0.0, 1.0);
                row[x] = (coverage * alpha as f32 + 0.5) as u8;
            }
            if !solid.is_empty() {
                row[solid].fill(alpha);
            }
        }
    }
}
