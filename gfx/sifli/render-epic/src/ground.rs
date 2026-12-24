//! What the target holds after the commands of a region.
//!
//! Most text, corners and translucent fills lie on one color: the screen's
//! background or a card. The emitter records what every command leaves
//! behind, and a later command over a single known color blends with that
//! color instead of reading the target.

use alloc::vec::Vec;

use crate::geom::Rect;

/// Areas remembered.
const AREAS: usize = 48;

/// How many of them count as older when the list is full.
const OLDER: usize = 32;

/// Pixels of a known area worth keeping among the older ones.
const LARGE: u32 = 2000;

/// Parts a rectangle may fall into, see [`Ground::parts`].
const PARTS: usize = 8;

/// A part of a rectangle and the RGB565 value all of it holds, if known.
pub(crate) type Part = (Rect, Option<u16>);

/// A drawn rectangle: every pixel holds `value`, or nothing is known.
#[derive(Clone, Copy)]
struct Area {
    rect: Rect,
    value: Option<u16>,
}

/// Drawn areas in painter order.
#[derive(Default)]
pub(crate) struct Ground {
    areas: Vec<Area>,
}

impl Ground {
    /// Forget everything.
    pub fn clear(&mut self) {
        self.areas.clear();
    }

    /// The RGB565 value every pixel of `rect` holds.
    pub fn find(&self, mut rect: Rect) -> Option<u16> {
        let mut value = None;
        for area in self.areas.iter().rev() {
            if !area.rect.touches(rect) {
                continue;
            }
            let held = area.value?;
            if value.is_some_and(|value| value != held) {
                return None;
            }
            if area.rect.contains(rect) {
                return Some(held);
            }
            // The rest of `rect` may still hold the same value.
            value = Some(held);
            rect = rect.without(area.rect);
        }
        None
    }

    /// Cut `rect` into `out` along the drawn areas that show in it. False
    /// when it falls into too many parts.
    pub fn parts(&self, rect: Rect, out: &mut Vec<Part>) -> bool {
        out.clear();
        // Pieces no later area covers.
        let mut open = [Rect::default(); PARTS];
        open[0] = rect;
        let mut count = 1;
        for area in self.areas.iter().rev() {
            let mut index = 0;
            while index < count {
                let piece = open[index];
                if !area.rect.touches(piece) {
                    index += 1;
                    continue;
                }
                let shown = piece.intersect(area.rect);
                count -= 1;
                open[index] = open[count];
                for rest in piece.subtract(shown) {
                    if rest.area() == 0 {
                        continue;
                    }
                    if count == PARTS {
                        return false;
                    }
                    open[count] = rest;
                    count += 1;
                }
                if out.len() == PARTS {
                    return false;
                }
                out.push((shown, area.value));
            }
        }
        out.extend(open[..count].iter().map(|&piece| (piece, None)));
        out.len() <= PARTS
    }

    /// Record that `rect` was drawn and now holds `value` everywhere, or
    /// unknown pixels.
    pub fn record(&mut self, rect: Rect, value: Option<u16>) {
        // Pixels without a record are unknown.
        if value.is_none() && !self.areas.iter().any(|area| area.rect.touches(rect)) {
            return;
        }
        while self.areas.pop_if(|last| rect.contains(last.rect)).is_some() {}
        if self
            .areas
            .last()
            .is_some_and(|last| last.value == value && last.rect.contains(rect))
        {
            return;
        }
        if self.areas.len() == AREAS {
            self.thin();
        }
        self.areas.push(Area { rect, value });
    }

    /// Make room among the older areas. Large ones of a known color stay, and
    /// the small ones drawn between two of them become one unknown area.
    fn thin(&mut self) {
        let mut kept = 0;
        let mut lost: Option<Rect> = None;
        for index in 0..OLDER {
            let area = self.areas[index];
            if area.value.is_none() || area.rect.area() < LARGE {
                lost = Some(lost.map_or(area.rect, |lost| lost.union(area.rect)));
                continue;
            }
            if let Some(rect) = lost.take_if(|lost| !area.rect.contains(*lost)) {
                self.areas[kept] = Area { rect, value: None };
                kept += 1;
            }
            lost = None;
            self.areas[kept] = area;
            kept += 1;
        }
        if let Some(rect) = lost {
            self.areas[kept] = Area { rect, value: None };
            kept += 1;
        }
        if kept > OLDER / 2 {
            // Large areas over each other: keep the background.
            let first = self.areas[1].rect;
            let rect = self.areas[2..kept]
                .iter()
                .fold(first, |all, area| all.union(area.rect));
            self.areas[1] = Area { rect, value: None };
            kept = 2;
        }
        self.areas.drain(kept..OLDER);
    }
}
