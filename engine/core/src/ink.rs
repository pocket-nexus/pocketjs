//! Where a subtree can paint, so a walk passes over what the screen does not
//! show.
//!
//! A long message is one row of hundreds of paragraphs of which the window
//! shows ten. Painting culls every op against the clip, but reaching those ops
//! means resolving each style and placing each glyph again in every frame.
//! [`Ink`] is the rectangle a node and everything below it stay inside, in the
//! parent's coordinates; it is kept on the node until something in the subtree
//! changes.
//!
//! The rectangle is loose on purpose: a text's width is not known without
//! placing it, so a text reaches across every x and its rows bound it in y,
//! and a perspective root reaches everywhere. A rectangle too large costs a
//! walk; one too small would lose pixels.
//!
//! [`Tree::mark_ink`] drops the rectangles of a node and of its ancestors up to
//! the first that clips: what a clipping node paints ends at its own box.

use alloc::string::String;

use crate::draw::{affine_aabb, local_affine, Affine, Clip};
use crate::spec;
use crate::style::{self, StyleTable};
use crate::text::Fonts;
use crate::tree::Tree;

/// Farther than any surface: a side without a bound.
const FAR: f32 = 1.0e6;
/// The deepest shadow (`draw::Walker::emit_shadow`) ends 14 px below its box.
const SHADOW: f32 = 16.0;
/// Antialiased edges and positions rounded to whole pixels.
const EDGE: f32 = 1.0;

/// The rectangle a subtree paints inside, in its parent's coordinates.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Ink {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    /// `Tree::ink_epoch` when it was measured; another value is stale.
    pub epoch: u32,
    /// The node clips its children: their changes leave this rectangle alone.
    pub clips: bool,
}

impl Ink {
    const NOTHING: [f32; 4] = [FAR, FAR, -FAR, -FAR];
    const EVERYWHERE: [f32; 4] = [-FAR, -FAR, FAR, FAR];

    fn is_empty(&self) -> bool {
        self.x0 >= self.x1 || self.y0 >= self.y1
    }

    /// Whether, under `world`, nothing of it comes within `margin` of `clip`.
    pub(crate) fn misses(&self, world: &Affine, clip: &Clip, margin: f32) -> bool {
        if self.is_empty() {
            return true;
        }
        let on = affine_aabb(world, [self.x0, self.y0, self.x1, self.y1]);
        on.x1 + margin < clip.x0
            || on.x0 - margin > clip.x1
            || on.y1 + margin < clip.y0
            || on.y0 - margin > clip.y1
    }
}

/// The ink of `slot`'s subtree, from the node when it is current.
pub(crate) fn of(tree: &Tree, styles: &StyleTable, fonts: &Fonts, slot: u32) -> Ink {
    let kept = tree.slots[slot as usize].ink.get();
    if kept.epoch == tree.ink_epoch {
        return kept;
    }
    let ink = measure(tree, styles, fonts, slot);
    tree.slots[slot as usize].ink.set(ink);
    ink
}

fn measure(tree: &Tree, styles: &StyleTable, fonts: &Fonts, slot: u32) -> Ink {
    let node = &tree.slots[slot as usize];
    let r = style::resolve(node, styles, true);
    let clips = r.overflow == spec::Overflow::Hidden as u8;
    let ink = |[x0, y0, x1, y1]: [f32; 4]| Ink {
        x0: x0.clamp(-FAR, FAR),
        y0: y0.clamp(-FAR, FAR),
        x1: x1.clamp(-FAR, FAR),
        y1: y1.clamp(-FAR, FAR),
        epoch: tree.ink_epoch,
        clips,
    };
    if r.display == spec::Display::None as u8 {
        return ink(Ink::NOTHING);
    }
    if r.perspective > 0.0 {
        return ink(Ink::EVERYWHERE);
    }
    let l = node.layout;
    let around = if r.shadow > 0 { SHADOW } else { EDGE };
    let mut local = [-around, -around, l.w + around, l.h + around];
    if node.node_type == spec::NodeType::Text as u8 {
        let mut run = String::new();
        tree.collect_run(slot, &mut run);
        local[0] = -FAR;
        local[2] = FAR;
        // Rows a wrap makes are counted where layout measured the box.
        if r.text_wrap != 0 && node.placed {
            local[3] = FAR;
        } else {
            let row = fonts.row_extent(r.font_slot as u8, r.line_height);
            let rows = 1 + run.bytes().filter(|&b| b == b'\n').count();
            local[1] = local[1].min(-row);
            local[3] = l.h.max(rows as f32 * row) + row;
        }
    } else if !clips && node.points.is_some() {
        // A frame loop moves them: not worth measuring again for each frame.
        local = Ink::EVERYWHERE;
    } else if !clips {
        for &child in &node.children {
            let Some(child) = tree.resolve(child) else {
                continue;
            };
            let child = of(tree, styles, fonts, child);
            if !child.is_empty() {
                local = [
                    local[0].min(child.x0),
                    local[1].min(child.y0),
                    local[2].max(child.x1),
                    local[3].max(child.y1),
                ];
            }
        }
    }
    let outer = affine_aabb(&local_affine(&l, &r), local);
    ink([outer.x0, outer.y0, outer.x1, outer.y1])
}

/// Whether a change of `prop` can move or resize what a node paints. The
/// others colour what is inside the box, order it, or answer hits.
pub(crate) const fn follows(prop: u8) -> bool {
    use spec::prop::*;
    !matches!(
        prop,
        BG_COLOR
            | GRAD_FROM
            | GRAD_TO
            | GRAD_DIR
            | GRAD_VIA
            | GRAD_VIA_POS
            | RADIUS
            | OPACITY
            | BORDER_COLOR
            | BORDER_WIDTH
            | BEVEL_OUTER_LIGHT
            | BEVEL_OUTER_DARK
            | BEVEL_INNER_LIGHT
            | BEVEL_INNER_DARK
            | BEVEL_WIDTH
            | CURSOR
            | TEXT_COLOR
            | TEXT_ALIGN
            | TEXT_GROUP
            | TRACKING
            | Z_INDEX
            | HIT_PASS
            | ARC_START
            | ARC_SWEEP
            | ARC_WIDTH
    )
}
