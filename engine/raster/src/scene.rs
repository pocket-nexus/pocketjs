//! Banded 32-row scene index and stack-resident front-to-back per-scanline
//! occlusion culler.
//!
//! Each DrawList is compiled once into compact 12-byte [`IndexedOp`] records
//! binned into 32-row physical Y-bands (`466 × 32 × 2 = 29.8 KB`, fitting
//! inside a 32 KB L1 D-Cache on 32-bit ESP32-S3 and ESP32-P4). When rendering a
//! strip or tile, overlapping records are walked front-to-back against a
//! stack-allocated [`RowOcclusion`] tracker:
//!   1. Records whose rows or columns are already covered by later opaque
//!      operations are culled before resource lookup or pixel shading.
//!   2. Partially occluded records are clipped to their tight uncovered
//!      envelope, and split around a common interior opaque cover (such as a
//!      card body occluding its own drop shadow and the background beneath it).
//!   3. `clear_span` runs only on the residual uncovered intervals on each row
//!      (zero clears when opaque geometry covers the strip).

use alloc::vec::Vec;
use core::mem::MaybeUninit;
use pocket_drivers::{DamageRect, FontView, RenderError, RenderResources};
use pocket_render::{logical_rect, word_len, xy as logical_xy, MAX_CLIP_DEPTH};
use pocket_spec::draw_op;

use crate::{Clip, RenderTarget};

/// Physical rows per Y-band and per L1-resident raster tile.
pub(crate) const STRIP_ROWS: i32 = 32;

/// Maximum disjoint uncovered X-intervals tracked per row in [`RowOcclusion`].
const MAX_SPANS_PER_ROW: usize = 6;

/// Stack capacity for surviving operations in one 32-row strip before spilling.
pub(crate) const STACK_DRAWS: usize = 48;

/// Inline zero-heap capacities for small DrawLists and partial band updates.
const INLINE_OPS: usize = 96;
const INLINE_BANDS: usize = 32;
const INLINE_BAND_OPS: usize = 256;

/// Maximum contiguous same-band `RECT` operations merged into one [`IndexedOp`].
const MAX_RECT_BATCH: usize = 128;

/// Maximum DrawList length indexed (`65,535 * 4 = 262,140` words); since every
/// indexed opcode is at least 4 words, `ops.len() <= u16::MAX` and `start` fits
/// in 20 bits by construction.
const MAX_INDEXABLE_WORDS: usize = (u16::MAX as usize) * 4;

/// Minimum covered interior gap width (in physical pixels) worth splitting a
/// surviving operation into left and right sub-clips.
const MIN_HOLE_SPLIT_PX: u16 = 16;

const START_MASK: u32 = 0x000f_ffff;
const OPCODE_SHIFT: u32 = 20;
const OPCODE_MASK: u32 = 0x0f;
const COUNT_SHIFT: u32 = 24;
const COUNT_MASK: u32 = 0x7f;
const FLAG_OPAQUE_RECT: u32 = 1 << 31;

/// Compact 12-byte indexed operation record (`3 × u32`, 32-bit aligned).
#[derive(Clone, Copy)]
pub(crate) struct IndexedOp {
    /// Bits `0..20`: word offset of the record in `words`;
    /// bits `20..24`: 4-bit opcode (`1..=8`);
    /// bits `24..31`: `(rect_count - 1)` for contiguous same-band `RECT` runs (`0..127`);
    /// bit `31`: opaque rectangular cover flag.
    start_and_flags: u32,
    /// Tight physical pixel bounds intersected with scissor and viewport.
    pub x0: u16,
    pub y0: u16,
    pub x1: u16,
    pub y1: u16,
}

impl IndexedOp {
    #[inline(always)]
    pub fn new(
        start: u32,
        opcode: u32,
        opaque_rect: bool,
        x0: u16,
        y0: u16,
        x1: u16,
        y1: u16,
    ) -> Self {
        debug_assert!((start as usize) <= MAX_INDEXABLE_WORDS);
        debug_assert!(opcode <= OPCODE_MASK);
        let start_and_flags = (start & START_MASK)
            | ((opcode & OPCODE_MASK) << OPCODE_SHIFT)
            | if opaque_rect { FLAG_OPAQUE_RECT } else { 0 };
        Self {
            start_and_flags,
            x0,
            y0,
            x1,
            y1,
        }
    }

    #[inline(always)]
    pub fn start(self) -> usize {
        (self.start_and_flags & START_MASK) as usize
    }

    #[inline(always)]
    pub fn opcode(self) -> u32 {
        (self.start_and_flags >> OPCODE_SHIFT) & OPCODE_MASK
    }

    #[inline(always)]
    pub fn rect_count(self) -> usize {
        (((self.start_and_flags >> COUNT_SHIFT) & COUNT_MASK) + 1) as usize
    }

    #[inline(always)]
    pub fn is_opaque_rect(self) -> bool {
        (self.start_and_flags & FLAG_OPAQUE_RECT) != 0
    }
}

/// Surviving operation scheduled to draw in painter order within one strip.
#[derive(Clone, Copy)]
pub(crate) struct StripDraw {
    pub op_index: u16,
    pub x0: u16,
    pub y0: u16,
    pub x1: u16,
    pub y1: u16,
    pub hole_x0: u16,
    pub hole_x1: u16,
}

impl StripDraw {
    #[inline(always)]
    pub fn has_hole(self) -> bool {
        self.hole_x0 < self.hole_x1
    }

    #[inline(always)]
    pub fn full_clip(self) -> Clip {
        Clip {
            x0: self.x0 as i32,
            y0: self.y0 as i32,
            x1: self.x1 as i32,
            y1: self.y1 as i32,
        }
    }

    #[inline(always)]
    pub fn left_right_clips(self) -> (Clip, Clip) {
        (
            Clip {
                x0: self.x0 as i32,
                y0: self.y0 as i32,
                x1: self.hole_x0 as i32,
                y1: self.y1 as i32,
            },
            Clip {
                x0: self.hole_x1 as i32,
                y0: self.y0 as i32,
                x1: self.x1 as i32,
                y1: self.y1 as i32,
            },
        )
    }

    #[inline(always)]
    pub fn clipped_rows(mut self, y0: u16, y1: u16) -> Option<Self> {
        self.y0 = self.y0.max(y0);
        self.y1 = self.y1.min(y1);
        (self.y0 < self.y1).then_some(self)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct SceneKey {
    words_len: usize,
    digest: [u32; 4],
    viewport_w: i32,
    viewport_h: i32,
    scale: u32,
    raster_revision: u64,
    band_mask: u64,
    strict: bool,
}

#[inline(always)]
pub(crate) const fn band_range_mask(b0: usize, b1: usize) -> u64 {
    let lo = if b0 >= 63 { !0u64 << 63 } else { !0u64 << b0 };
    let hi = if b1 >= 63 {
        !0u64
    } else {
        (2u64 << b1).wrapping_sub(1)
    };
    lo & hi
}

/// 32-bit-native 128-bit DrawList digest (SIMD-vectorizable uniform shifts,
/// zero 64-bit multiplies).
#[inline]
fn words_digest(words: &[u32]) -> [u32; 4] {
    let mut a = 0x243f_6a88u32 ^ (words.len() as u32);
    let mut b = 0x85a3_08d3u32;
    let mut c = 0x1319_8a2eu32;
    let mut d = 0x0370_7344u32;
    let mut chunks = words.chunks_exact(8);
    for chunk in &mut chunks {
        let m0 = chunk[0].wrapping_mul(0x9e37_79b1) ^ chunk[4].wrapping_mul(0x85eb_ca77);
        let m1 = chunk[1].wrapping_mul(0xc2b2_ae3d) ^ chunk[5].wrapping_mul(0x27d4_eb2f);
        let m2 = chunk[2].wrapping_mul(0x1656_67b1) ^ chunk[6].wrapping_mul(0x9e37_79b1);
        let m3 = chunk[3].wrapping_mul(0x27d4_eb2f) ^ chunk[7].wrapping_mul(0xc2b2_ae3d);
        a = a.rotate_left(13).wrapping_add(m0);
        b = b.rotate_left(13).wrapping_add(m1);
        c = c.rotate_left(13).wrapping_add(m2);
        d = d.rotate_left(13).wrapping_add(m3);
    }
    for (lane, &w) in chunks.remainder().iter().enumerate() {
        let mixed = w.wrapping_mul(0x9e37_79b1).rotate_left(11);
        match lane & 3 {
            0 => a = a.rotate_left(7) ^ mixed,
            1 => b = b.rotate_left(7) ^ mixed,
            2 => c = c.rotate_left(7) ^ mixed,
            _ => d = d.rotate_left(7) ^ mixed,
        }
    }
    a = (a ^ (a >> 15)).wrapping_mul(0x85eb_ca77);
    b = (b ^ (b >> 16)).wrapping_mul(0xc2b2_ae3d);
    c = (c ^ (c >> 13)).wrapping_mul(0x27d4_eb2f);
    d = (d ^ (d >> 16)).wrapping_mul(0x1656_67b1);
    [a ^ (a >> 16), b ^ (b >> 16), c ^ (c >> 16), d ^ (d >> 16)]
}

#[inline]
fn trim_tight<T>(vec: &mut Vec<T>, min_keep: usize) {
    let want = (vec.len() + (vec.len() >> 3)).max(min_keep);
    if vec.capacity() > want + (want >> 2) {
        vec.shrink_to(want);
    }
}

/// Reusable 32-row Y-banded DrawList spatial index with inline zero-heap prefix
/// storage (`0..INLINE_OPS` inline, `INLINE_OPS..` spilled to `ops_heap`).
pub(crate) struct SceneIndex {
    key: Option<SceneKey>,
    inline_ops: [MaybeUninit<IndexedOp>; INLINE_OPS],
    total_ops: usize,
    ops_heap: Vec<IndexedOp>,
    inline_band_offsets: [u32; INLINE_BANDS + 1],
    band_offsets_heap: Vec<u32>,
    inline_band_ops: [MaybeUninit<u16>; INLINE_BAND_OPS],
    band_ops_len: usize,
    band_ops_heap: Vec<u16>,
    inline_counts: [u32; INLINE_BANDS],
    scratch_counts: Vec<u32>,
    num_bands: usize,
    using_heap_bands: bool,
    using_heap_band_ops: bool,
}

impl SceneIndex {
    pub const fn new() -> Self {
        Self {
            key: None,
            inline_ops: [const { MaybeUninit::uninit() }; INLINE_OPS],
            total_ops: 0,
            ops_heap: Vec::new(),
            inline_band_offsets: [0; INLINE_BANDS + 1],
            band_offsets_heap: Vec::new(),
            inline_band_ops: [const { MaybeUninit::uninit() }; INLINE_BAND_OPS],
            band_ops_len: 0,
            band_ops_heap: Vec::new(),
            inline_counts: [0; INLINE_BANDS],
            scratch_counts: Vec::new(),
            num_bands: 0,
            using_heap_bands: false,
            using_heap_band_ops: false,
        }
    }

    /// Release all retained heap capacity when idle.
    pub fn shrink_to_fit(&mut self) {
        self.key = None;
        self.total_ops = 0;
        self.ops_heap = Vec::new();
        self.band_offsets_heap = Vec::new();
        self.band_ops_len = 0;
        self.band_ops_heap = Vec::new();
        self.scratch_counts = Vec::new();
        self.num_bands = 0;
        self.using_heap_bands = false;
        self.using_heap_band_ops = false;
    }

    /// Current heap capacity in bytes held by this index.
    pub fn heap_bytes(&self) -> usize {
        self.ops_heap.capacity() * core::mem::size_of::<IndexedOp>()
            + self.band_offsets_heap.capacity() * core::mem::size_of::<u32>()
            + self.band_ops_heap.capacity() * core::mem::size_of::<u16>()
            + self.scratch_counts.capacity() * core::mem::size_of::<u32>()
    }

    #[inline(always)]
    pub fn op(&self, idx: usize) -> IndexedOp {
        debug_assert!(idx < self.total_ops);
        if idx < INLINE_OPS {
            // SAFETY: `0..self.total_ops.min(INLINE_OPS)` were initialized.
            unsafe { self.inline_ops[idx].assume_init() }
        } else {
            self.ops_heap[idx - INLINE_OPS]
        }
    }

    #[inline(always)]
    fn write_op(&mut self, idx: usize, op: IndexedOp) {
        if idx < INLINE_OPS {
            self.inline_ops[idx].write(op);
        } else {
            self.ops_heap[idx - INLINE_OPS] = op;
        }
    }

    /// Remove or edge-trim earlier operations completely covered by a new
    /// opaque rectangle `[cx0..cx1, cy0..cy1]`.
    fn cull_under_opaque_cover(&mut self, cover: Clip) {
        let cx0 = cover.x0 as u16;
        let cy0 = cover.y0 as u16;
        let cx1 = cover.x1 as u16;
        let cy1 = cover.y1 as u16;
        let count = self.total_ops;
        let mut write = 0usize;
        for read in 0..count {
            let mut op = self.op(read);
            if cx0 <= op.x0 && op.x1 <= cx1 {
                if cy0 <= op.y0 && cy1 >= op.y1 {
                    continue;
                }
                if cy0 <= op.y0 && cy1 > op.y0 {
                    op.y0 = cy1;
                } else if cy1 >= op.y1 && cy0 < op.y1 {
                    op.y1 = cy0;
                }
            } else if cy0 <= op.y0 && op.y1 <= cy1 {
                if cx0 <= op.x0 && cx1 > op.x0 {
                    op.x0 = cx1;
                } else if cx1 >= op.x1 && cx0 < op.x1 {
                    op.x1 = cx0;
                }
            }
            if op.x0 < op.x1 && op.y0 < op.y1 {
                if write != read {
                    self.write_op(write, op);
                } else if op.x0 != self.op(read).x0
                    || op.y0 != self.op(read).y0
                    || op.x1 != self.op(read).x1
                    || op.y1 != self.op(read).y1
                {
                    self.write_op(write, op);
                }
                write += 1;
            }
        }
        self.total_ops = write;
        self.ops_heap.truncate(write.saturating_sub(INLINE_OPS));
    }

    #[inline]
    pub fn can_index(phys_w: i32, phys_h: i32, words_len: usize) -> bool {
        phys_w > 0
            && phys_h > 0
            && phys_w <= u16::MAX as i32
            && phys_h <= u16::MAX as i32
            && words_len <= MAX_INDEXABLE_WORDS
    }

    fn reset_build(&mut self, num_bands: usize) {
        self.key = None;
        self.total_ops = 0;
        self.ops_heap.clear();
        self.num_bands = num_bands;
        self.using_heap_bands = num_bands > INLINE_BANDS;
    }

    /// Build or reuse a strict index (validating clip balance and opcodes via
    /// [`DrawOps`], returning `Err(RenderError::InvalidFrame)` on malformed
    /// streams before any target pixel is modified).
    pub fn prepare_strict(
        &mut self,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        viewport: DamageRect,
        scale: u32,
    ) -> Result<(), RenderError> {
        self.prepare_strict_bands(resources, words, viewport, scale, u64::MAX)
    }

    /// Build or reuse a strict index covering at least the 32-row Y-bands set
    /// in `band_mask` (bit `63` represents all bands `>= 63`), validating the
    /// complete DrawList stream before any target pixel is modified.
    pub fn prepare_strict_bands(
        &mut self,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        viewport: DamageRect,
        scale: u32,
        band_mask: u64,
    ) -> Result<(), RenderError> {
        let digest = words_digest(words);
        let raster_revision = resources.raster_revision();
        let mut target_bands = band_mask;
        if let Some(prev) = self.key {
            if prev.strict
                && prev.words_len == words.len()
                && prev.viewport_w == viewport.x1
                && prev.viewport_h == viewport.y1
                && prev.scale == scale
                && prev.raster_revision == raster_revision
                && prev.digest == digest
            {
                if (prev.band_mask & band_mask) == band_mask {
                    return Ok(());
                }
                target_bands = if prev.band_mask.count_ones() >= 2 {
                    u64::MAX
                } else {
                    prev.band_mask | band_mask
                };
            }
        }
        let key = SceneKey {
            words_len: words.len(),
            digest,
            viewport_w: viewport.x1,
            viewport_h: viewport.y1,
            scale,
            raster_revision,
            band_mask: target_bands,
            strict: true,
        };
        let scale_i = scale as i32;
        let phys_h = viewport.y1 * scale_i;
        let num_bands = ((phys_h + STRIP_ROWS - 1) / STRIP_ROWS).max(1) as usize;
        self.reset_build(num_bands);

        if target_bands == 0 {
            // Still validate the entire DrawList stream strictly.
            let mut depth = 0usize;
            let mut at = 0usize;
            let words_len = words.len();
            while at < words_len {
                while at + 4 <= words_len && words[at] == draw_op::RECT {
                    at += 4;
                }
                if at >= words_len {
                    break;
                }
                let len = word_len(words, at).map_err(|_| RenderError::InvalidFrame)?;
                match words[at] {
                    draw_op::SCISSOR => {
                        if depth >= MAX_CLIP_DEPTH {
                            return Err(RenderError::InvalidFrame);
                        }
                        depth += 1;
                    }
                    draw_op::SCISSOR_POP => {
                        if depth == 0 {
                            return Err(RenderError::InvalidFrame);
                        }
                        depth -= 1;
                    }
                    _ => {}
                }
                at += len;
            }
            if depth != 0 {
                return Err(RenderError::InvalidFrame);
            }
            self.finalize_bands(0);
            self.key = Some(key);
            return Ok(());
        }

        let mut stack = [viewport; MAX_CLIP_DEPTH];
        let mut depth = 0usize;
        let mut clip = viewport;
        let mut at = 0usize;
        let words_len = words.len();
        let mut font_cache: Option<(u8, Option<FontView<'_>>)> = None;
        while at < words_len {
            let opcode = words[at];
            if opcode == draw_op::RECT {
                if at + 4 > words_len {
                    return Err(RenderError::InvalidFrame);
                }
                at = self.consume_rect_run(
                    words,
                    at,
                    clip,
                    viewport,
                    scale_i,
                    target_bands,
                    true,
                )?;
                continue;
            }
            if opcode == draw_op::TEX_QUAD {
                if at + 9 > words_len {
                    return Err(RenderError::InvalidFrame);
                }
                at = self.consume_tex_quad_run(
                    words,
                    at,
                    clip,
                    viewport,
                    scale_i,
                    target_bands,
                    true,
                )?;
                continue;
            }
            let len = word_len(words, at).map_err(|_| RenderError::InvalidFrame)?;
            match opcode {
                draw_op::SCISSOR => {
                    if depth >= MAX_CLIP_DEPTH {
                        return Err(RenderError::InvalidFrame);
                    }
                    stack[depth] = clip;
                    depth += 1;
                    clip = viewport.intersect(logical_rect(words[at + 1], words[at + 2]));
                }
                draw_op::SCISSOR_POP => {
                    if depth == 0 {
                        return Err(RenderError::InvalidFrame);
                    }
                    depth -= 1;
                    clip = stack[depth];
                }
                _ => {
                    let slice = &words[at..at + len];
                    self.push_decoded_op(
                        resources,
                        &mut font_cache,
                        opcode,
                        slice,
                        at as u32,
                        clip,
                        viewport,
                        scale_i,
                        target_bands,
                    );
                }
            }
            at += len;
        }
        if depth != 0 {
            return Err(RenderError::InvalidFrame);
        }

        self.finalize_bands(target_bands);
        self.key = Some(key);
        Ok(())
    }

    /// Build an index using the lenient interpreter rules of `render_scaled*`
    /// (`SCISSOR_POP` at depth 0 resets to screen; unknown or truncated records
    /// stop the stream cleanly).
    pub fn prepare_lenient(
        &mut self,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        viewport: DamageRect,
        scale: u32,
    ) {
        let key = SceneKey {
            words_len: words.len(),
            digest: words_digest(words),
            viewport_w: viewport.x1,
            viewport_h: viewport.y1,
            scale,
            raster_revision: resources.raster_revision(),
            band_mask: u64::MAX,
            strict: false,
        };
        if self.key == Some(key) {
            return;
        }
        let scale_i = scale as i32;
        let phys_h = viewport.y1 * scale_i;
        let num_bands = ((phys_h + STRIP_ROWS - 1) / STRIP_ROWS).max(1) as usize;
        self.reset_build(num_bands);

        let mut stack = [viewport; MAX_CLIP_DEPTH];
        let mut depth = 0usize;
        let mut clip = viewport;
        let mut at = 0usize;
        let mut font_cache: Option<(u8, Option<FontView<'_>>)> = None;
        while at < words.len() {
            if words[at] == draw_op::RECT {
                if at + 4 > words.len() {
                    break;
                }
                let Ok(next_at) =
                    self.consume_rect_run(words, at, clip, viewport, scale_i, u64::MAX, false)
                else {
                    break;
                };
                at = next_at;
                continue;
            }
            if words[at] == draw_op::TEX_QUAD {
                if at + 9 > words.len() {
                    break;
                }
                let Ok(next_at) =
                    self.consume_tex_quad_run(words, at, clip, viewport, scale_i, u64::MAX, false)
                else {
                    break;
                };
                at = next_at;
                continue;
            }
            match words[at] {
                draw_op::SCISSOR => {
                    if at + 3 > words.len() || depth >= MAX_CLIP_DEPTH {
                        break;
                    }
                    stack[depth] = clip;
                    depth += 1;
                    clip = viewport.intersect(logical_rect(words[at + 1], words[at + 2]));
                    at += 3;
                }
                draw_op::SCISSOR_POP => {
                    if depth > 0 {
                        depth -= 1;
                        clip = stack[depth];
                    } else {
                        clip = viewport;
                    }
                    at += 1;
                }
                _ => {
                    let Ok(len) = word_len(words, at) else {
                        break;
                    };
                    let slice = &words[at..at + len];
                    self.push_decoded_op(
                        resources,
                        &mut font_cache,
                        slice[0],
                        slice,
                        at as u32,
                        clip,
                        viewport,
                        scale_i,
                        u64::MAX,
                    );
                    at += len;
                }
            }
        }

        self.finalize_bands(u64::MAX);
        self.key = Some(key);
    }

    /// Tight register-resident consumer for contiguous `draw_op::RECT` runs
    /// (covering 100% of scanline arc spans and multi-rect fills without per-op
    /// iterator overhead).
    #[allow(clippy::too_many_arguments)]
    #[inline]
    fn consume_rect_run(
        &mut self,
        words: &[u32],
        mut at: usize,
        logical_clip: DamageRect,
        viewport: DamageRect,
        scale: i32,
        band_mask: u64,
        strict: bool,
    ) -> Result<usize, RenderError> {
        let clip_log = logical_clip.intersect(viewport);
        let words_len = words.len();
        if clip_log.is_empty() {
            while at < words_len && words[at] == draw_op::RECT {
                if at + 4 > words_len {
                    return if strict {
                        Err(RenderError::InvalidFrame)
                    } else {
                        Ok(at)
                    };
                }
                at += 4;
            }
            return Ok(at);
        }

        let pcx0 = clip_log.x0 * scale;
        let pcy0 = clip_log.y0 * scale;
        let pcx1 = clip_log.x1 * scale;
        let pcy1 = clip_log.y1 * scale;

        // Register-resident batch accumulator: avoids reading and rewriting
        // `inline_ops` / `ops_heap` on every 1-row scanline span.
        let mut acc_count = 0usize;
        let mut acc_start = 0usize;
        let mut acc_band = 0usize;
        let mut acc_opaque = false;
        let mut acc_x0 = 0i32;
        let mut acc_y0 = 0i32;
        let mut acc_x1 = 0i32;
        let mut acc_y1 = 0i32;

        macro_rules! flush_acc_no_reset {
            ($this:ident) => {
                if acc_count > 0 {
                    let start_and_flags = ((acc_start as u32) & START_MASK)
                        | ((draw_op::RECT & OPCODE_MASK) << OPCODE_SHIFT)
                        | (((acc_count as u32 - 1) & COUNT_MASK) << COUNT_SHIFT)
                        | if acc_opaque { FLAG_OPAQUE_RECT } else { 0 };
                    let indexed = IndexedOp {
                        start_and_flags,
                        x0: acc_x0 as u16,
                        y0: acc_y0 as u16,
                        x1: acc_x1 as u16,
                        y1: acc_y1 as u16,
                    };
                    if $this.total_ops < INLINE_OPS {
                        $this.inline_ops[$this.total_ops].write(indexed);
                    } else {
                        $this.ops_heap.push(indexed);
                    }
                    $this.total_ops += 1;
                }
            };
        }

        macro_rules! flush_acc {
            ($this:ident) => {
                if acc_count > 0 {
                    flush_acc_no_reset!($this);
                    acc_count = 0;
                }
            };
        }

        while at < words_len && words[at] == draw_op::RECT {
            if at + 4 > words_len {
                flush_acc_no_reset!(self);
                return if strict {
                    Err(RenderError::InvalidFrame)
                } else {
                    Ok(at)
                };
            }
            let a = words[at + 3] >> 24;
            if a == 0 {
                flush_acc!(self);
                at += 4;
                continue;
            }
            let xy_w = words[at + 1];
            let wh_w = words[at + 2];
            let lx = xy_w as u16 as i16 as i32;
            let ly = (xy_w >> 16) as u16 as i16 as i32;
            let lw = (wh_w & 0xffff) as i32;
            let lh = (wh_w >> 16) as i32;
            if lw <= 0 || lh <= 0 {
                flush_acc!(self);
                at += 4;
                continue;
            }
            let (bx0, by0, bx1, by1) = if scale == 1 {
                (
                    lx.max(pcx0),
                    ly.max(pcy0),
                    (lx + lw).min(pcx1),
                    (ly + lh).min(pcy1),
                )
            } else {
                (
                    (lx.saturating_mul(scale)).max(pcx0),
                    (ly.saturating_mul(scale)).max(pcy0),
                    ((lx + lw).saturating_mul(scale)).min(pcx1),
                    ((ly + lh).saturating_mul(scale)).min(pcy1),
                )
            };
            if bx0 >= bx1 || by0 >= by1 {
                flush_acc!(self);
                at += 4;
                continue;
            }

            let opaque_rect = a == 255;
            let b0 = (by0 >> 5) as usize;
            let b1 = ((by1 - 1) >> 5) as usize;
            if band_mask != u64::MAX && (band_range_mask(b0, b1) & band_mask) == 0 {
                flush_acc!(self);
                at += 4;
                continue;
            }
            let thin_or_translucent =
                !opaque_rect || (by1 - by0) <= 4 || ((bx1 - bx0) < 64 && (by1 - by0) <= 32);

            if acc_count > 0
                && acc_count < MAX_RECT_BATCH
                && thin_or_translucent
                && b0 == b1
                && b0 == acc_band
                && at == acc_start + acc_count * 4
            {
                acc_opaque = false;
                acc_x0 = acc_x0.min(bx0);
                acc_y0 = acc_y0.min(by0);
                acc_x1 = acc_x1.max(bx1);
                acc_y1 = acc_y1.max(by1);
                acc_count += 1;
                at += 4;
                continue;
            }

            flush_acc!(self);

            if opaque_rect && (bx1 - bx0) >= 64 && (by1 - by0) >= 32 {
                self.cull_under_opaque_cover(Clip {
                    x0: bx0,
                    y0: by0,
                    x1: bx1,
                    y1: by1,
                });
            }

            if thin_or_translucent && b0 == b1 {
                acc_start = at;
                acc_count = 1;
                acc_band = b0;
                acc_opaque = opaque_rect;
                acc_x0 = bx0;
                acc_y0 = by0;
                acc_x1 = bx1;
                acc_y1 = by1;
            } else {
                let indexed = IndexedOp::new(
                    at as u32,
                    draw_op::RECT,
                    opaque_rect,
                    bx0 as u16,
                    by0 as u16,
                    bx1 as u16,
                    by1 as u16,
                );
                if self.total_ops < INLINE_OPS {
                    self.inline_ops[self.total_ops].write(indexed);
                } else {
                    self.ops_heap.push(indexed);
                }
                self.total_ops += 1;
            }
            at += 4;
        }
        flush_acc_no_reset!(self);
        Ok(at)
    }

    /// Tight register-resident consumer for contiguous `draw_op::TEX_QUAD`
    /// runs (rounded-box 4-corner batches, sprite batches, and scaled text).
    #[allow(clippy::too_many_arguments)]
    #[inline]
    fn consume_tex_quad_run(
        &mut self,
        words: &[u32],
        mut at: usize,
        logical_clip: DamageRect,
        viewport: DamageRect,
        scale: i32,
        band_mask: u64,
        strict: bool,
    ) -> Result<usize, RenderError> {
        let clip_log = logical_clip.intersect(viewport);
        let words_len = words.len();
        if clip_log.is_empty() {
            while at < words_len && words[at] == draw_op::TEX_QUAD {
                if at + 9 > words_len {
                    return if strict {
                        Err(RenderError::InvalidFrame)
                    } else {
                        Ok(at)
                    };
                }
                at += 9;
            }
            return Ok(at);
        }
        let pcx0 = clip_log.x0 * scale;
        let pcy0 = clip_log.y0 * scale;
        let pcx1 = clip_log.x1 * scale;
        let pcy1 = clip_log.y1 * scale;

        while at < words_len && words[at] == draw_op::TEX_QUAD {
            if at + 9 > words_len {
                return if strict {
                    Err(RenderError::InvalidFrame)
                } else {
                    Ok(at)
                };
            }
            let xy_w = words[at + 2];
            let wh_w = words[at + 3];
            let lx = xy_w as u16 as i16 as i32;
            let ly = (xy_w >> 16) as u16 as i16 as i32;
            let lw = (wh_w & 0xffff) as i32;
            let lh = (wh_w >> 16) as i32;
            if lw > 0 && lh > 0 {
                let (bx0, by0, bx1, by1) = if scale == 1 {
                    (
                        lx.max(pcx0),
                        ly.max(pcy0),
                        (lx + lw).min(pcx1),
                        (ly + lh).min(pcy1),
                    )
                } else {
                    (
                        (lx.saturating_mul(scale)).max(pcx0),
                        (ly.saturating_mul(scale)).max(pcy0),
                        ((lx + lw).saturating_mul(scale)).min(pcx1),
                        ((ly + lh).saturating_mul(scale)).min(pcy1),
                    )
                };
                if bx0 < bx1 && by0 < by1 {
                    let b0 = (by0 >> 5) as usize;
                    let b1 = ((by1 - 1) >> 5) as usize;
                    if band_mask == u64::MAX || (band_range_mask(b0, b1) & band_mask) != 0 {
                        let indexed = IndexedOp::new(
                            at as u32,
                            draw_op::TEX_QUAD,
                            false,
                            bx0 as u16,
                            by0 as u16,
                            bx1 as u16,
                            by1 as u16,
                        );
                        if self.total_ops < INLINE_OPS {
                            self.inline_ops[self.total_ops].write(indexed);
                        } else {
                            self.ops_heap.push(indexed);
                        }
                        self.total_ops += 1;
                    }
                }
            }
            at += 9;
        }
        Ok(at)
    }

    #[allow(clippy::too_many_arguments)]
    #[inline]
    fn push_decoded_op<'a, R: RenderResources + ?Sized>(
        &mut self,
        resources: &'a R,
        font_cache: &mut Option<(u8, Option<FontView<'a>>)>,
        opcode: u32,
        op_words: &[u32],
        start: u32,
        logical_clip: DamageRect,
        viewport: DamageRect,
        scale: i32,
        band_mask: u64,
    ) {
        if matches!(
            opcode,
            draw_op::SCISSOR | draw_op::SCISSOR_POP | draw_op::TEXT_RUN | draw_op::TEXT_RUN_XF
        ) {
            return;
        }
        let clip_log = logical_clip.intersect(viewport);
        if clip_log.is_empty() {
            return;
        }
        let phys_clip = Clip {
            x0: clip_log.x0 * scale,
            y0: clip_log.y0 * scale,
            x1: clip_log.x1 * scale,
            y1: clip_log.y1 * scale,
        };

        let mut opaque_rect = false;
        let bounds = match opcode {
            draw_op::RECT => {
                let a = op_words[3] >> 24;
                if a == 0 {
                    return;
                }
                opaque_rect = a == 255;
                scale_rect(logical_rect(op_words[1], op_words[2]), scale).intersect(phys_clip)
            }
            draw_op::GRAD_RECT => {
                let a0 = op_words[3] >> 24;
                let a1 = op_words[4] >> 24;
                if a0 == 0 && a1 == 0 {
                    return;
                }
                opaque_rect = a0 == 255 && a1 == 255;
                scale_rect(logical_rect(op_words[1], op_words[2]), scale).intersect(phys_clip)
            }
            draw_op::TEX_QUAD => {
                // Never call `resources.texture` during indexing so single-fetch
                // resource providers only resolve visible operations.
                scale_rect(logical_rect(op_words[2], op_words[3]), scale).intersect(phys_clip)
            }
            draw_op::TRI => {
                if (op_words[4] >> 24) == 0
                    && (op_words[5] >> 24) == 0
                    && (op_words[6] >> 24) == 0
                {
                    return;
                }
                tri_phys_bounds([op_words[1], op_words[2], op_words[3]], scale, phys_clip)
            }
            draw_op::TEX_TRI => {
                tri_phys_bounds([op_words[2], op_words[5], op_words[8]], scale, phys_clip)
            }
            draw_op::GLYPH_RUN => {
                glyph_phys_bounds(resources, font_cache, op_words, scale, phys_clip)
            }
            _ => return,
        };

        if bounds.x0 >= bounds.x1 || bounds.y0 >= bounds.y1 {
            return;
        }
        if band_mask != u64::MAX {
            let b0 = (bounds.y0 >> 5) as usize;
            let b1 = ((bounds.y1 - 1) >> 5) as usize;
            if (band_range_mask(b0, b1) & band_mask) == 0 {
                return;
            }
        }

        if opaque_rect && (bounds.x1 - bounds.x0) >= 64 && (bounds.y1 - bounds.y0) >= 32 {
            self.cull_under_opaque_cover(bounds);
        }

        let indexed = IndexedOp::new(
            start,
            opcode,
            opaque_rect,
            bounds.x0 as u16,
            bounds.y0 as u16,
            bounds.x1 as u16,
            bounds.y1 as u16,
        );
        if self.total_ops < INLINE_OPS {
            self.inline_ops[self.total_ops].write(indexed);
        } else {
            self.ops_heap.push(indexed);
        }
        self.total_ops += 1;
    }

    fn finalize_bands(&mut self, band_mask: u64) {
        let num_bands = self.num_bands;
        let ops_count = self.total_ops;
        debug_assert!(ops_count <= u16::MAX as usize + 1);

        let inline_n = ops_count.min(INLINE_OPS);
        let inline_slice = unsafe {
            core::slice::from_raw_parts(self.inline_ops.as_ptr().cast::<IndexedOp>(), inline_n)
        };
        let heap_slice = &self.ops_heap[..];

        macro_rules! for_heap_bands {
            ($b0:expr, $b1:expr, |$b:ident| $body:block) => {{
                let b0 = $b0;
                let b1 = $b1;
                if b0 < 63 {
                    let mut m =
                        band_range_mask(b0, b1.min(62)) & (band_mask & 0x7fff_ffff_ffff_ffff);
                    while m != 0 {
                        let $b = m.trailing_zeros() as usize;
                        m &= m - 1;
                        $body
                    }
                }
                if b1 >= 63 && (band_mask >> 63) != 0 {
                    for $b in b0.max(63)..=b1 {
                        $body
                    }
                }
            }};
        }

        let mut sum = 0u32;
        if self.using_heap_bands {
            self.scratch_counts.clear();
            if self.scratch_counts.capacity() < num_bands {
                self.scratch_counts.reserve_exact(num_bands);
            }
            self.scratch_counts.resize(num_bands, 0);
            for op in inline_slice.iter().chain(heap_slice.iter()) {
                let b0 = (op.y0 >> 5) as usize;
                let b1 = ((op.y1 - 1) >> 5) as usize;
                for_heap_bands!(b0, b1, |b| {
                    self.scratch_counts[b] += 1;
                });
            }
            self.band_offsets_heap.clear();
            if self.band_offsets_heap.capacity() < num_bands + 1 {
                self.band_offsets_heap.reserve_exact(num_bands + 1);
            }
            self.band_offsets_heap.resize(num_bands + 1, 0);
            for b in 0..num_bands {
                self.band_offsets_heap[b] = sum;
                let cnt = self.scratch_counts[b];
                self.scratch_counts[b] = sum;
                sum += cnt;
            }
            self.band_offsets_heap[num_bands] = sum;
        } else {
            self.inline_counts[..num_bands].fill(0);
            for op in inline_slice.iter().chain(heap_slice.iter()) {
                let b0 = (op.y0 >> 5) as usize;
                let b1 = ((op.y1 - 1) >> 5) as usize;
                let mut m = band_range_mask(b0, b1) & band_mask;
                while m != 0 {
                    let b = m.trailing_zeros() as usize;
                    m &= m - 1;
                    self.inline_counts[b] += 1;
                }
            }
            for b in 0..num_bands {
                self.inline_band_offsets[b] = sum;
                let cnt = self.inline_counts[b];
                self.inline_counts[b] = sum;
                sum += cnt;
            }
            self.inline_band_offsets[num_bands] = sum;
        }

        let total = sum as usize;
        self.band_ops_len = total;
        if total <= INLINE_BAND_OPS {
            self.using_heap_band_ops = false;
            if self.using_heap_bands {
                for (op_idx, op) in inline_slice.iter().chain(heap_slice.iter()).enumerate() {
                    let b0 = (op.y0 >> 5) as usize;
                    let b1 = ((op.y1 - 1) >> 5) as usize;
                    for_heap_bands!(b0, b1, |b| {
                        let dst = self.scratch_counts[b] as usize;
                        self.inline_band_ops[dst].write(op_idx as u16);
                        self.scratch_counts[b] += 1;
                    });
                }
            } else {
                for (op_idx, op) in inline_slice.iter().chain(heap_slice.iter()).enumerate() {
                    let b0 = (op.y0 >> 5) as usize;
                    let b1 = ((op.y1 - 1) >> 5) as usize;
                    let mut m = band_range_mask(b0, b1) & band_mask;
                    while m != 0 {
                        let b = m.trailing_zeros() as usize;
                        m &= m - 1;
                        let dst = self.inline_counts[b] as usize;
                        self.inline_band_ops[dst].write(op_idx as u16);
                        self.inline_counts[b] += 1;
                    }
                }
            }
        } else {
            self.using_heap_band_ops = true;
            self.band_ops_heap.clear();
            if self.band_ops_heap.capacity() < total {
                self.band_ops_heap.reserve_exact(total);
            }
            // SAFETY: every slot in `0..total` is written once by the CSR scatter
            // below (`sum` is the exact masked band count over the same slice).
            unsafe {
                self.band_ops_heap.set_len(total);
            }
            let dst_ptr = self.band_ops_heap.as_mut_ptr();
            if self.using_heap_bands {
                for (op_idx, op) in inline_slice.iter().chain(heap_slice.iter()).enumerate() {
                    let b0 = (op.y0 >> 5) as usize;
                    let b1 = ((op.y1 - 1) >> 5) as usize;
                    for_heap_bands!(b0, b1, |b| {
                        let dst = self.scratch_counts[b] as usize;
                        unsafe {
                            dst_ptr.add(dst).write(op_idx as u16);
                        }
                        self.scratch_counts[b] += 1;
                    });
                }
            } else {
                for (op_idx, op) in inline_slice.iter().chain(heap_slice.iter()).enumerate() {
                    let b0 = (op.y0 >> 5) as usize;
                    let b1 = ((op.y1 - 1) >> 5) as usize;
                    let mut m = band_range_mask(b0, b1) & band_mask;
                    while m != 0 {
                        let b = m.trailing_zeros() as usize;
                        m &= m - 1;
                        let dst = self.inline_counts[b] as usize;
                        unsafe {
                            dst_ptr.add(dst).write(op_idx as u16);
                        }
                        self.inline_counts[b] += 1;
                    }
                }
            }
        }

        if self.ops_heap.is_empty() {
            if self.ops_heap.capacity() > 0 {
                self.ops_heap = Vec::new();
            }
        } else {
            let max_keep = self.ops_heap.len() + (self.ops_heap.len() >> 2) + 8;
            if self.ops_heap.capacity() > max_keep {
                self.ops_heap
                    .shrink_to(self.ops_heap.len() + (self.ops_heap.len() >> 3) + 4);
            }
        }
        if self.using_heap_bands {
            trim_tight(&mut self.band_offsets_heap, INLINE_BANDS + 1);
            trim_tight(&mut self.scratch_counts, INLINE_BANDS);
        } else if self.band_offsets_heap.capacity() > 0 || self.scratch_counts.capacity() > 0 {
            self.band_offsets_heap = Vec::new();
            self.scratch_counts = Vec::new();
        }
        if self.using_heap_band_ops {
            let max_keep = self.band_ops_heap.len() + (self.band_ops_heap.len() >> 3) + 16;
            if self.band_ops_heap.capacity() > max_keep {
                self.band_ops_heap
                    .shrink_to(self.band_ops_heap.len() + 8);
            }
        } else if self.band_ops_heap.capacity() > 0 {
            self.band_ops_heap = Vec::new();
        }
    }

    #[inline]
    pub fn band_slice(&self, band: usize) -> &[u16] {
        if band >= self.num_bands {
            return &[];
        }
        let (s, e) = if self.using_heap_bands {
            (
                self.band_offsets_heap[band] as usize,
                self.band_offsets_heap[band + 1] as usize,
            )
        } else {
            (
                self.inline_band_offsets[band] as usize,
                self.inline_band_offsets[band + 1] as usize,
            )
        };
        if self.using_heap_band_ops {
            &self.band_ops_heap[s..e]
        } else {
            debug_assert!(e <= self.band_ops_len);
            // SAFETY: `0..self.band_ops_len` were initialized in `finalize_bands`.
            unsafe {
                core::slice::from_raw_parts(
                    self.inline_band_ops.as_ptr().cast::<u16>().add(s),
                    e - s,
                )
            }
        }
    }
}

#[inline]
fn scale_rect(r: DamageRect, scale: i32) -> Clip {
    if r.is_empty() {
        return Clip {
            x0: 0,
            y0: 0,
            x1: 0,
            y1: 0,
        };
    }
    Clip {
        x0: r.x0.saturating_mul(scale),
        y0: r.y0.saturating_mul(scale),
        x1: r.x1.saturating_mul(scale),
        y1: r.y1.saturating_mul(scale),
    }
}

#[inline]
fn tri_phys_bounds(verts: [u32; 3], scale: i32, clip: Clip) -> Clip {
    let [(x0, y0), (x1, y1), (x2, y2)] = verts.map(|w| {
        let (x, y) = logical_xy(w);
        (x * scale, y * scale)
    });
    Clip {
        x0: x0.min(x1).min(x2),
        y0: y0.min(y1).min(y2),
        x1: x0.max(x1).max(x2),
        y1: y0.max(y1).max(y2),
    }
    .intersect(clip)
}

#[inline]
fn glyph_phys_bounds<'a, R: RenderResources + ?Sized>(
    resources: &'a R,
    font_cache: &mut Option<(u8, Option<FontView<'a>>)>,
    op_words: &[u32],
    scale: i32,
    phys_clip: Clip,
) -> Clip {
    let pairs = op_words[3..].as_chunks::<2>().0;
    if pairs.is_empty() {
        return Clip {
            x0: 0,
            y0: 0,
            x1: 0,
            y1: 0,
        };
    }
    let slot = (op_words[1] & 0xff) as u8;
    let atlas_opt = match *font_cache {
        Some((cached_slot, view)) if cached_slot == slot => view,
        _ => {
            let view = resources.font_atlas(slot);
            *font_cache = Some((slot, view));
            view
        }
    };
    // Use tight cell bounds whenever the font atlas reports well-formed cell
    // dimensions; keep `phys_clip` for invalid FontViews so `OperationResources`
    // still validates and reports `RenderError::InvalidFrame`.
    if let Some(atlas) = atlas_opt {
        if atlas.cell_w == 0
            || atlas.cell_h == 0
            || atlas.raster_density == 0
            || atlas.cell_w > 4096
            || atlas.cell_h > 4096
        {
            return phys_clip;
        }
        if (op_words[2] >> 24) == 0 {
            let cov_bytes = (atlas.cell_w as usize)
                .saturating_mul(atlas.cell_h as usize)
                .saturating_mul(atlas.raster_density as usize)
                .saturating_mul(atlas.raster_density as usize)
                .saturating_mul(atlas.glyph_count as usize);
            if cov_bytes <= atlas.bitmap.len() {
                return Clip {
                    x0: 0,
                    y0: 0,
                    x1: 0,
                    y1: 0,
                };
            }
            return phys_clip;
        }
        let glyph_count = atlas.glyph_count;
        let mut min_lx = i32::MAX;
        let mut min_ly = i32::MAX;
        let mut max_lx = i32::MIN;
        let mut max_ly = i32::MIN;
        let mut any = false;
        for pair in pairs {
            if (pair[1] as u16) >= glyph_count {
                continue;
            }
            let (lx, ly) = logical_xy(pair[0]);
            min_lx = min_lx.min(lx);
            min_ly = min_ly.min(ly);
            max_lx = max_lx.max(lx);
            max_ly = max_ly.max(ly);
            any = true;
        }
        if !any {
            return Clip {
                x0: 0,
                y0: 0,
                x1: 0,
                y1: 0,
            };
        }
        let cw = atlas.cell_w as i32 * scale;
        let ch = atlas.cell_h as i32 * scale;
        return Clip {
            x0: min_lx * scale,
            y0: min_ly * scale,
            x1: (max_lx * scale).saturating_add(cw),
            y1: (max_ly * scale).saturating_add(ch),
        }
        .intersect(phys_clip);
    }
    Clip {
        x0: 0,
        y0: 0,
        x1: 0,
        y1: 0,
    }
}

/// Stack-allocated per-scanline uncovered X-interval tracker for one `<= 32`-row
/// physical strip (`804` bytes on stack).
pub(crate) struct RowOcclusion {
    spans: [[MaybeUninit<[u16; 2]>; MAX_SPANS_PER_ROW]; STRIP_ROWS as usize],
    counts: [u8; STRIP_ROWS as usize],
    alive_mask: u32,
    strip_y0: u16,
    rows: usize,
}

impl RowOcclusion {
    #[inline]
    pub fn new(strip: Clip) -> Self {
        let rows = (strip.y1 - strip.y0) as usize;
        debug_assert!((1..=STRIP_ROWS as usize).contains(&rows));
        let mut spans =
            [[const { MaybeUninit::uninit() }; MAX_SPANS_PER_ROW]; STRIP_ROWS as usize];
        let mut counts = [0u8; STRIP_ROWS as usize];
        let initial = [strip.x0 as u16, strip.x1 as u16];
        for r in 0..rows {
            spans[r][0].write(initial);
            counts[r] = 1;
        }
        let alive_mask = if rows == 32 {
            u32::MAX
        } else {
            (1u32 << rows) - 1
        };
        Self {
            spans,
            counts,
            alive_mask,
            strip_y0: strip.y0 as u16,
            rows,
        }
    }

    #[inline(always)]
    fn row_spans(&self, r: usize) -> &[[u16; 2]] {
        let cnt = self.counts[r] as usize;
        // SAFETY: `0..cnt` on row `r` were initialized by `new` or `subtract_rows`.
        unsafe { core::slice::from_raw_parts(self.spans[r].as_ptr().cast::<[u16; 2]>(), cnt) }
    }

    #[inline(always)]
    pub fn is_fully_occluded(&self) -> bool {
        self.alive_mask == 0
    }

    /// Test `op` (intersected with `strip`) against remaining uncovered spans,
    /// and if `op` is an opaque rectangular cover, subtract it from `self`.
    #[inline]
    pub fn test_and_occlude(
        &mut self,
        op_index: u16,
        op: IndexedOp,
        strip: Clip,
    ) -> Option<StripDraw> {
        let ox0 = op.x0.max(strip.x0 as u16);
        let oy0 = op.y0.max(strip.y0 as u16);
        let ox1 = op.x1.min(strip.x1 as u16);
        let oy1 = op.y1.min(strip.y1 as u16);
        if ox0 >= ox1 || oy0 >= oy1 {
            return None;
        }
        let r0 = (oy0 - self.strip_y0) as usize;
        let r1 = (oy1 - self.strip_y0) as usize;
        let span_rows = r1 - r0;
        let op_mask = if span_rows == 32 {
            u32::MAX
        } else {
            ((1u32 << span_rows) - 1) << r0
        };
        let active = self.alive_mask & op_mask;
        if active == 0 {
            return None;
        }

        let mut vis_x0 = u16::MAX;
        let mut vis_x1 = 0u16;
        let mut vis_r0 = STRIP_ROWS as usize;
        let mut vis_r1 = 0usize;
        let mut hole_init = false;
        let mut hole_x0 = 0u16;
        let mut hole_x1 = u16::MAX;

        let mut bits = active;
        while bits != 0 {
            let r = bits.trailing_zeros() as usize;
            bits &= bits - 1;
            let row_spans = self.row_spans(r);
            let mut row_hit = false;
            let mut best_g0 = 0u16;
            let mut best_g1 = 0u16;
            let mut prev_end: Option<u16> = None;

            for &[a, b] in row_spans {
                if b <= ox0 {
                    continue;
                }
                if a >= ox1 {
                    break;
                }
                let ia = a.max(ox0);
                let ib = b.min(ox1);
                vis_x0 = vis_x0.min(ia);
                vis_x1 = vis_x1.max(ib);
                if let Some(pe) = prev_end {
                    if ia > pe && (ia - pe) > (best_g1 - best_g0) {
                        best_g0 = pe;
                        best_g1 = ia;
                    }
                }
                prev_end = Some(ib);
                row_hit = true;
            }

            if row_hit {
                vis_r0 = vis_r0.min(r);
                vis_r1 = vis_r1.max(r + 1);
                if best_g1 > best_g0 {
                    if !hole_init {
                        hole_x0 = best_g0;
                        hole_x1 = best_g1;
                        hole_init = true;
                    } else {
                        hole_x0 = hole_x0.max(best_g0);
                        hole_x1 = hole_x1.min(best_g1);
                    }
                } else {
                    hole_x0 = 1;
                    hole_x1 = 0;
                    hole_init = true;
                }
            }
        }

        if vis_x0 >= vis_x1 {
            return None;
        }

        if op.is_opaque_rect() {
            self.subtract_rows(active, ox0, ox1);
        }

        let (hx0, hx1) = if hole_init
            && hole_x1 > hole_x0
            && (hole_x1 - hole_x0) >= MIN_HOLE_SPLIT_PX
            && hole_x0 > vis_x0
            && hole_x1 < vis_x1
        {
            (hole_x0, hole_x1)
        } else {
            (0, 0)
        };

        Some(StripDraw {
            op_index,
            x0: vis_x0,
            y0: self.strip_y0 + vis_r0 as u16,
            x1: vis_x1,
            y1: self.strip_y0 + vis_r1 as u16,
            hole_x0: hx0,
            hole_x1: hx1,
        })
    }

    fn subtract_rows(&mut self, active: u32, ox0: u16, ox1: u16) {
        let mut bits = active;
        while bits != 0 {
            let r = bits.trailing_zeros() as usize;
            bits &= bits - 1;
            let cnt = self.counts[r] as usize;
            let mut out = [[0u16; 2]; MAX_SPANS_PER_ROW];
            let mut n = 0usize;
            for idx in 0..cnt {
                let [a, b] = unsafe { self.spans[r][idx].assume_init() };
                if b <= ox0 || a >= ox1 {
                    out[n] = [a, b];
                    n += 1;
                } else if ox0 <= a && b <= ox1 {
                    // Completely covered.
                } else if a < ox0 && ox1 < b {
                    if cnt < MAX_SPANS_PER_ROW {
                        out[n] = [a, ox0];
                        out[n + 1] = [ox1, b];
                        n += 2;
                    } else {
                        out[n] = [a, b];
                        n += 1;
                    }
                } else if a < ox0 {
                    out[n] = [a, ox0];
                    n += 1;
                } else {
                    out[n] = [ox1, b];
                    n += 1;
                }
            }
            for (dst, &val) in self.spans[r][..n].iter_mut().zip(&out[..n]) {
                dst.write(val);
            }
            self.counts[r] = n as u8;
            if n == 0 {
                self.alive_mask &= !(1u32 << r);
            }
        }
    }

    /// Invoke `clear_span(y, x0, x1)` for every uncovered horizontal interval.
    #[inline]
    pub fn for_each_uncovered(&self, mut f: impl FnMut(i32, i32, i32)) {
        let mut bits = self.alive_mask;
        while bits != 0 {
            let r = bits.trailing_zeros() as usize;
            if r >= self.rows {
                break;
            }
            bits &= bits - 1;
            let y = self.strip_y0 as i32 + r as i32;
            for &[a, b] in self.row_spans(r) {
                f(y, a as i32, b as i32);
            }
        }
    }

    /// Invoke `f(y, x0, x1)` for uncovered intervals in physical rows `[y0..y1)`.
    #[inline]
    pub fn for_each_uncovered_rows(&self, y0: i32, y1: i32, mut f: impl FnMut(i32, i32, i32)) {
        let base = self.strip_y0 as i32;
        let r0 = (y0 - base).max(0) as usize;
        let r1 = (y1 - base).min(self.rows as i32).max(0) as usize;
        if r0 >= r1 {
            return;
        }
        let span = r1 - r0;
        let mask = if span == 32 {
            u32::MAX
        } else {
            ((1u32 << span) - 1) << r0
        };
        let mut bits = self.alive_mask & mask;
        while bits != 0 {
            let r = bits.trailing_zeros() as usize;
            bits &= bits - 1;
            let y = base + r as i32;
            for &[a, b] in self.row_spans(r) {
                f(y, a as i32, b as i32);
            }
        }
    }
}

/// Plan and execute one physical `<= 32`-row strip `[strip.y0 .. strip.y1)`
/// inside a single Y-band (`strip.y0 / 32 == (strip.y1 - 1) / 32`) with zero
/// heap allocation for up to [`STACK_DRAWS`] surviving operations.
pub(crate) fn run_strip<T: RenderTarget, E>(
    scene: &SceneIndex,
    target: &mut T,
    stride: i32,
    clear: bool,
    strip: Clip,
    mut draw_op_fn: impl FnMut(&mut T, StripDraw) -> Result<(), E>,
) -> Result<(), E> {
    if strip.x0 >= strip.x1 || strip.y0 >= strip.y1 {
        return Ok(());
    }
    let band = (strip.y0 / STRIP_ROWS) as usize;
    let band_ops = scene.band_slice(band);
    let mut occ = RowOcclusion::new(strip);

    let mut stack_buf: [MaybeUninit<StripDraw>; STACK_DRAWS] =
        [const { MaybeUninit::uninit() }; STACK_DRAWS];
    let mut stack_len = 0usize;
    let mut overflow: Vec<StripDraw> = Vec::new();

    // Front-to-back occlusion pass.
    for &op_idx in band_ops.iter().rev() {
        if occ.is_fully_occluded() {
            break;
        }
        let op = scene.op(op_idx as usize);
        if let Some(draw) = occ.test_and_occlude(op_idx, op, strip) {
            if stack_len < STACK_DRAWS {
                stack_buf[stack_len].write(draw);
                stack_len += 1;
            } else {
                overflow.push(draw);
            }
        }
    }

    // Clear only pixels that no opaque operation covers.
    if clear && !occ.is_fully_occluded() {
        occ.for_each_uncovered(|y, x0, x1| {
            target.clear_span((y * stride + x0) as usize, (x1 - x0) as usize);
        });
    }

    // Back-to-front painter-order execution pass.
    for &draw in overflow.iter().rev() {
        draw_op_fn(target, draw)?;
    }
    for idx in (0..stack_len).rev() {
        let draw = unsafe { stack_buf[idx].assume_init() };
        draw_op_fn(target, draw)?;
    }
    Ok(())
}

/// Partition `root` along 32-row Y-band boundaries and run [`run_strip`] on
/// each band-local L1-cache-resident tile.
pub(crate) fn run_region<T: RenderTarget, E>(
    scene: &SceneIndex,
    target: &mut T,
    stride: i32,
    clear: bool,
    root: Clip,
    mut draw_op_fn: impl FnMut(&mut T, StripDraw) -> Result<(), E>,
) -> Result<(), E> {
    if root.x0 >= root.x1 || root.y0 >= root.y1 {
        return Ok(());
    }
    let mut y0 = root.y0;
    while y0 < root.y1 {
        let band_end = ((y0 / STRIP_ROWS) + 1) * STRIP_ROWS;
        let y1 = band_end.min(root.y1);
        let strip = Clip {
            x0: root.x0,
            y0,
            x1: root.x1,
            y1,
        };
        run_strip(scene, target, stride, clear, strip, &mut draw_op_fn)?;
        y0 = y1;
    }
    Ok(())
}
