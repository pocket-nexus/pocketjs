//! Small rectangles drawn as one image.
//!
//! The core draws a rounded gradient as rows of short strips, and an icon as
//! a handful of tiny boxes. A command for each costs far more than its
//! pixels, so the planner groups neighbours and the CPU composes them into B,
//! G, R, A pixels of a scratch plane, transparent where no rectangle draws.

use alloc::vec::Vec;

use pocket_spec as spec;

use crate::arena::Window;
use crate::cmd::Cmd;
use crate::cost;
use crate::emit::Context;
use crate::executor::Executor;
use crate::geom::{logical_rect, pack_wh, pack_xy, physical_rect, Clip, Rect};
use crate::plan::PlanItem;

/// Words of one RECT record.
pub(crate) const RECT_WORDS: usize = 4;

/// Physical pixels of the largest rectangle that joins a group.
const MAX_PIXELS: u32 = 192;

/// How far a group may fall behind its best length before the search ends. A
/// row begins with a strip that costs its whole width and earns it with the
/// strips that follow.
const PATIENCE: u32 = 8 * cost::COMMAND;

/// Rectangles the search looks past the best length.
const LOOKAHEAD: usize = 16;

/// A group while the planner extends it.
struct Group {
    bounds: Clip,
    /// Rows at or below `row` hold rectangles left of `right` only.
    row: i32,
    right: i32,
}

impl Group {
    /// Add a rectangle if one image can show the same pixels: it covers what
    /// the group drew there, or lies beside all of it.
    fn add(&mut self, rect: Clip, opaque: bool) -> bool {
        if rect.y0 >= self.bounds.y1 {
            self.row = rect.y0;
            self.right = rect.x1;
        } else if rect.y0 >= self.row && rect.x0 >= self.right {
            self.right = rect.x1;
        } else if opaque {
            if rect.y0 < self.row {
                self.row = rect.y0;
                self.right = self.bounds.x1;
            }
            self.right = self.right.max(rect.x1);
        } else {
            return false;
        }
        self.bounds = self.bounds.union(rect);
        true
    }
}

/// Plan the adjacent RECT records `ops`, which begin at word `at` and share
/// `clip`, at `scale` physical pixels to a logical one.
pub(crate) fn plan_rects(
    ops: &[u32],
    at: usize,
    clip: Clip,
    scale: u32,
    group: bool,
    out: &mut Vec<PlanItem>,
) {
    let ops = ops.as_chunks::<RECT_WORDS>().0;
    let visible = |op: &[u32; RECT_WORDS]| {
        let rect = if op[3] >> 24 == 0 {
            Clip::empty()
        } else {
            logical_rect(op[1], op[2]).intersect(clip)
        };
        (rect, op[3] >> 24 == 255)
    };
    let small = |rect: Clip| physical_rect(rect, scale).area() <= MAX_PIXELS;
    let mut index = 0;
    while let Some(op) = ops.get(index) {
        let start = index;
        index += 1;
        let (first, opaque) = visible(op);
        if first.is_empty() {
            continue;
        }
        let single = PlanItem::Rect {
            logical: first,
            color: op[3],
        };
        if !group || index == ops.len() || !small(first) {
            out.push(single);
            continue;
        }
        let mut group = Group {
            bounds: first,
            row: first.y0,
            right: first.x1,
        };
        let mut apart = cost::fill(physical_rect(first, scale), opaque);
        // The end of the group that saves most, and its bounds.
        let mut saved = 0;
        let mut best = None;
        for (next, op) in ops.iter().enumerate().skip(index) {
            if next - best.map_or(index, |(end, _)| end) == LOOKAHEAD {
                break;
            }
            let (rect, opaque) = visible(op);
            if rect.is_empty() {
                continue;
            }
            if !small(rect) || !group.add(rect, opaque) {
                break;
            }
            apart += cost::fill(physical_rect(rect, scale), opaque);
            let together = cost::image(physical_rect(group.bounds, scale));
            if apart > together + saved {
                saved = apart - together;
                best = Some((next + 1, group.bounds));
            } else if together + saved > apart + PATIENCE {
                break;
            }
        }
        let Some((end, bounds)) = best else {
            out.push(single);
            continue;
        };
        out.push(PlanItem::Rects {
            at: at + start * RECT_WORDS,
            count: end - start,
            bounds,
            clip,
        });
        index = end;
    }
}

/// An ABGR color as a B, G, R, A pixel in memory order.
fn pixel(color: u32) -> [u8; 4] {
    let [r, g, b, a] = color.to_le_bytes();
    [b, g, r, a]
}

/// Draw the RECT records `ops` into the packed pixels of `window`. Returns how
/// many at the front end above the window's last row.
fn compose(
    ops: &[[u32; RECT_WORDS]],
    clip: Clip,
    scale: u32,
    window: Rect,
    bytes: &mut [u8],
) -> usize {
    bytes.fill(0);
    let pixels = bytes.as_chunks_mut::<4>().0;
    let mut finished = 0;
    let mut open = false;
    for op in ops {
        let rect = logical_rect(op[1], op[2]).intersect(clip);
        let rect = if op[3] >> 24 == 0 {
            Rect::default()
        } else {
            physical_rect(rect, scale)
        };
        open |= rect.y + rect.h > window.y + window.h;
        finished += usize::from(!open);
        let rect = rect.intersect(window);
        if rect.is_empty() {
            continue;
        }
        let color = pixel(op[3]);
        let start = (rect.y - window.y) * window.w + rect.x - window.x;
        for row in 0..rect.h {
            let start = (start + row * window.w) as usize;
            pixels[start..start + rect.w as usize].fill(color);
        }
    }
    finished
}

impl<E: Executor> Context<'_, E> {
    /// Draw a group of RECT records inside `bounds`, clipped to `clip`.
    pub(crate) fn rects(&mut self, ops: &[u32], bounds: Clip, clip: Clip) -> Option<()> {
        let ops = ops.as_chunks::<RECT_WORDS>().0;
        let bounds = self.local(bounds);
        let limit = self.caps.coordinate_limit;
        let widest = limit.min(self.caps.mask_bytes / 4);
        let (right, bottom) = (bounds.x + bounds.w, bounds.y + bounds.h);
        let mut x = bounds.x;
        while x < right {
            let w = widest.min(right - x);
            let mut y = bounds.y;
            // The rectangles before this one end above `y`.
            let mut first = 0;
            while y < bottom {
                let Window { at, rows, after } = self.arena.take(w * 4, (bottom - y).min(limit))?;
                self.wait(after)?;
                let window = Rect { x, y, w, h: rows };
                let bytes = at.offset as usize..(at.offset + at.stride * rows) as usize;
                let pixels = self.executor.mask_mut(at.mask).get_mut(bytes)?;
                first += compose(&ops[first..], clip, self.scale, window, pixels);
                let cmd = Cmd::BlendImage {
                    dst: window,
                    image: at,
                    under: self.known(window),
                };
                self.submit(cmd, window)?;
                self.arena.read(self.submitted);
                self.ground.record(window, None);
                self.stats.epic_blends += 1;
                y += rows;
            }
            x += w;
        }
        Some(())
    }
}

/// The RECT record of `rect`.
pub(crate) fn rect_op(rect: Clip, color: u32) -> [u32; RECT_WORDS] {
    [
        spec::draw_op::RECT,
        pack_xy(rect.x0, rect.y0),
        pack_wh(rect.x1 - rect.x0, rect.y1 - rect.y0),
        color,
    ]
}
