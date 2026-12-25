//! Leaving out pixels that a later opaque item covers.
//!
//! A card hides most of the background, and its shadow and border lie under
//! its face. Before a fill or a gradient is submitted, the rectangles drawn
//! over it later are cut out of it where the pixels saved cost more than the
//! added commands.

use alloc::vec::Vec;

use crate::geom::Clip;
use crate::plan::PlanItem;

/// Logical pixels of the smallest rectangle worth cutting out.
const MIN_COVER: i32 = 600;

/// A plan item that replaces every pixel of its bounds.
#[derive(Clone, Copy)]
pub(crate) struct Cover {
    /// Position in the plan.
    pub index: usize,
    pub bounds: Clip,
}

/// Collect the covers of `plan`; `bounds` holds the pixels of each item.
pub(crate) fn collect(plan: &[PlanItem], bounds: &[Clip], out: &mut Vec<Cover>) {
    out.clear();
    for (index, (item, bounds)) in plan.iter().zip(bounds).enumerate() {
        let opaque = match *item {
            PlanItem::Rect { color, .. } => color >> 24 == 255,
            PlanItem::Gradient { from, to, .. } => (from & to) >> 24 == 255,
            _ => false,
        };
        if opaque && (bounds.x1 - bounds.x0) * (bounds.y1 - bounds.y0) >= MIN_COVER {
            out.push(Cover {
                index,
                bounds: *bounds,
            });
        }
    }
}

/// Split `area` into `out`, the parts to draw when `covers` are drawn over it
/// later. `cost` is the price of one command over a rectangle.
pub(crate) fn cut<'a>(
    area: Clip,
    covers: impl Iterator<Item = &'a Cover>,
    cost: impl Fn(Clip) -> u32,
    out: &mut Vec<Clip>,
) {
    out.clear();
    out.push(area);
    for &Cover { bounds: cover, .. } in covers {
        if cover.intersect(area).is_empty() {
            continue;
        }
        let mut index = 0;
        while index < out.len() {
            let part = out[index];
            let hole = cover.intersect(part);
            if hole.is_empty() {
                index += 1;
                continue;
            }
            if hole == part {
                out.swap_remove(index);
                continue;
            }
            // The rows above and below the hole in full, or the columns
            // beside it.
            let rows = part.subtract(hole);
            let columns = [
                Clip::new(part.x0, part.y0, hole.x0, part.y1),
                Clip::new(hole.x1, part.y0, part.x1, part.y1),
                Clip::new(hole.x0, part.y0, hole.x1, hole.y0),
                Clip::new(hole.x0, hole.y1, hole.x1, part.y1),
            ];
            let price = |parts: &[Clip; 4]| -> u32 {
                let parts = parts.iter().filter(|part| !part.is_empty());
                parts.map(|&part| cost(part)).sum()
            };
            let (by_rows, by_columns) = (price(&rows), price(&columns));
            index += 1;
            if by_rows.min(by_columns) < cost(part) {
                let parts = if by_rows <= by_columns { rows } else { columns };
                let mut parts = parts.into_iter().filter(|part| !part.is_empty());
                if let Some(first) = parts.next() {
                    out[index - 1] = first;
                }
                // The other parts miss this cover.
                out.extend(parts);
            }
        }
    }
}
