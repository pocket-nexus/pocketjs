//! Coverage blends: glyph runs, coverage textures and solid quads.
//!
//! The CPU composes coverage in windows of the scratch planes and submits
//! the rows that hold any. Textured quads that lie apart, such as the
//! corners of a card, get windows of their own.

use core::ops::Range;

use alloc::vec::Vec;

use pocket_drivers::TexView;

use crate::arena::{self, Window};
use crate::cmd::{Cmd, MaskRef};
use crate::cost;
use crate::emit::Context;
use crate::executor::Executor;
use crate::geom::{channels, logical_rect, Clip, Point, Rect};
use crate::ground::Part;
use crate::mask::{Canvas, Coverage, GlyphRun, InkCache, QuadCache, QuadEdges, Rows};
use crate::plan::TEX_QUAD_WORDS;
use crate::textures::Textures;

/// Storage for coverage that keeps its capacity between frames.
#[derive(Default)]
pub(crate) struct Scratch {
    /// Atlas columns of the current glyph run.
    columns: Vec<u16>,
    inks: InkCache,
    quads: QuadCache,
    /// Parts of the current fill or gradient.
    pub parts: Vec<Clip>,
    /// Parts of the current translucent fill, by the color below.
    pub shown: Vec<Part>,
}

/// What the quads of a run have in common.
struct QuadRun<'a> {
    ops: &'a [u32],
    view: TexView<'a>,
    /// Packed copy of the texture's alpha.
    packed: Option<usize>,
    color: [u8; 3],
    alpha: u32,
}

impl<E: Executor> Context<'_, E> {
    /// Blend coverage over the physical `bounds`, in windows that fit the
    /// executor's planes and coordinate registers. `compose` writes every
    /// byte of a canvas.
    pub(crate) fn blend_a8(
        &mut self,
        bounds: Rect,
        color: [u8; 3],
        mut compose: impl FnMut(&Textures, &mut Scratch, &mut Canvas<'_>),
    ) -> Option<()> {
        if bounds.is_empty() {
            return Some(());
        }
        let limit = self.caps.coordinate_limit;
        let widest = limit.min(self.caps.mask_bytes & !3);
        let (right, bottom) = (bounds.x + bounds.w, bounds.y + bounds.h);
        let mut windows = 0;
        let mut x = bounds.x;
        while x < right {
            let w = widest.min(right - x);
            let mut y = bounds.y;
            while y < bottom {
                let rows = (bottom - y).min(limit).min(Rows::MAX);
                let Window { at, rows, after } = self.arena.take(arena::stride(w), rows)?;
                self.wait(after)?;
                let bytes = at.offset as usize..(at.offset + at.stride * rows) as usize;
                let window = Rect { x, y, w, h: rows };
                let mut canvas = Canvas {
                    bytes: self.executor.mask_mut(at.mask).get_mut(bytes)?,
                    stride: at.stride as usize,
                    window,
                    rows: Rows::default(),
                };
                compose(self.textures, self.scratch, &mut canvas);
                let covered = canvas.rows;
                let under = self.known(window);
                self.blend_rows(window, at, &covered, color, under)?;
                windows += 1;
                y += rows;
            }
            x += w;
        }
        if windows > 1 {
            self.stats.mask_bands += windows;
        }
        Some(())
    }

    /// Blend the covered rows of a composed window. Blank rows end a command
    /// when they cost more than the next command. `under` is the color below
    /// the whole window.
    fn blend_rows(
        &mut self,
        window: Rect,
        at: MaskRef,
        covered: &Rows,
        color: [u8; 3],
        under: Option<u16>,
    ) -> Option<()> {
        let gap = cost::COMMAND / cost::blend_row(window.w, under.is_some());
        let mut from = 0;
        while let Some(rows) = covered.next(from, gap) {
            let dst = Rect {
                y: window.y + rows.start,
                h: rows.end - rows.start,
                ..window
            };
            let mask = MaskRef {
                offset: at.offset + at.stride * rows.start,
                ..at
            };
            let cmd = Cmd::BlendA8 {
                dst,
                mask,
                color,
                alpha: 255,
                under: under.or_else(|| self.known(dst)),
            };
            self.submit(cmd, dst)?;
            self.arena.read(self.submitted);
            self.ground.record(dst, None);
            self.stats.epic_blends += 1;
            from = rows.end;
        }
        Some(())
    }

    /// Blend a constant coverage of `alpha`.
    pub(crate) fn blend_solid(&mut self, bounds: Rect, color: [u8; 3], alpha: u8) -> Option<()> {
        self.blend_a8(bounds, color, |_, _, canvas| canvas.fill(alpha))
    }

    /// Blend a solid quad with antialiased edges inside `bounds`.
    pub(crate) fn blend_quad(
        &mut self,
        quad: [Point; 4],
        bounds: Rect,
        color: [u8; 3],
        alpha: u8,
    ) -> Option<()> {
        let edges = QuadEdges::new(quad);
        self.blend_a8(bounds, color, |_, _, canvas| edges.compose(alpha, canvas))
    }

    /// Draw a glyph run inside `bounds`. False leaves it to the CPU.
    pub(crate) fn glyphs(
        &mut self,
        op: &[u32],
        bounds: Clip,
        slot: u8,
        color: u32,
    ) -> Option<bool> {
        let (r, g, b, alpha) = channels(color);
        if alpha == 0 {
            return Some(true);
        }
        let res = self.res;
        let Some(atlas) = res.font_atlas(slot) else {
            return Some(true);
        };
        let rect = self.local(bounds);
        if !self.caps.a8_blend || self.joins_batch(bounds, self.caps.thresholds.min_blend) {
            return Some(false);
        }
        let run = GlyphRun::new(atlas, res.font_revision(slot), op, self.scale, alpha);
        run.columns(&mut self.scratch.columns);
        let color = [r as u8, g as u8, b as u8];
        self.blend_a8(rect, color, |_, scratch, canvas| {
            canvas.clear();
            run.compose(&scratch.columns, &mut scratch.inks, canvas);
        })?;
        Some(true)
    }

    /// Draw a run of coverage quads, the TEX_QUAD records `ops`, clipped to
    /// `clip`; `bounds` holds their pixels. False leaves them to the CPU.
    ///
    /// Neighbours in the list share a window when one command over both costs
    /// less than two.
    pub(crate) fn alpha_quads(
        &mut self,
        ops: &[u32],
        handle: i32,
        modulate: u32,
        bounds: Clip,
        clip: Clip,
    ) -> Option<bool> {
        let (r, g, b, alpha) = channels(modulate);
        if alpha == 0 {
            return Some(true);
        }
        let res = self.res;
        let Some(view) = res.texture(handle) else {
            return Some(false);
        };
        let rect = self.local(bounds);
        if !self.caps.a8_blend || self.joins_batch(bounds, self.caps.thresholds.min_blend) {
            return Some(false);
        }
        let run = QuadRun {
            ops,
            view,
            packed: self.textures.pack(res, handle, &view, self.submission),
            color: [r as u8, g as u8, b as u8],
            alpha,
        };
        let known = self.known(rect).is_some();
        // The quads of the open window, and their pixels.
        let mut quads = 0..0;
        let mut open = Rect::default();
        for (index, op) in ops.as_chunks::<TEX_QUAD_WORDS>().0.iter().enumerate() {
            let rect = self.local(logical_rect(op[2], op[3]).intersect(clip));
            if rect.is_empty() {
                continue;
            }
            if quads.is_empty() {
                open = rect;
                quads.start = index;
            } else {
                let union = open.union(rect);
                let apart = cost::blend(open, known) + cost::blend(rect, known);
                if cost::blend(union, known) < apart {
                    open = union;
                } else {
                    self.blend_quads(&run, quads.clone(), open)?;
                    open = rect;
                    quads.start = index;
                }
            }
            quads.end = index + 1;
        }
        self.blend_quads(&run, quads, open)?;
        Some(true)
    }

    fn blend_quads(&mut self, run: &QuadRun<'_>, quads: Range<usize>, bounds: Rect) -> Option<()> {
        let scale = self.scale;
        let ops = &run.ops[quads.start * TEX_QUAD_WORDS..quads.end * TEX_QUAD_WORDS];
        self.blend_a8(bounds, run.color, |textures, scratch, canvas| {
            canvas.clear();
            let coverage = Coverage {
                view: run.view,
                packed: run.packed.map(|copy| textures.packed(copy)),
            };
            for op in ops.as_chunks::<TEX_QUAD_WORDS>().0 {
                coverage.compose(op, scale, run.alpha, &mut scratch.quads, canvas);
            }
        })
    }
}
