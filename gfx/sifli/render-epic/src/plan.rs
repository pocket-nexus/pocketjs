//! One pass over the DrawList per frame.
//!
//! The planner decodes the DrawList once, recovers the shapes the core
//! flattened into triangles, groups alpha-only texture quads into runs, and
//! records everything the per-region emitter needs as plain integers. Region
//! clipping and hardware thresholds are applied later by [`crate::emit`], so
//! the same plan serves every damage region of a frame.

use alloc::vec::Vec;

use pocket_drivers::RenderResources;
use pocket_spec as spec;

use crate::geom::{logical_rect, point_bounds, Clip, Point, Rect};
use crate::image::{plan_rects, RECT_WORDS};
use crate::mesh::{self, TEX_TRI_WORDS};
use crate::ops::{Decoder, Op};
use crate::quad::{collect_solid_quad, collect_texture_quad, order_texture_quad};
use crate::textures::Textures;

/// Words of one TEX_QUAD record.
pub(crate) const TEX_QUAD_WORDS: usize = 9;

/// One planned DrawList item. Rectangles are logical viewport coordinates,
/// already intersected with the scissor in effect (`clip`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PlanItem {
    /// Solid rectangle.
    Rect { logical: Clip, color: u32 },
    /// `count` adjacent RECTs of one clip that one image shows.
    Rects {
        at: usize,
        count: usize,
        bounds: Clip,
        clip: Clip,
    },
    /// Two-stop gradient; `original` is the unclipped rectangle.
    Gradient {
        at: usize,
        original: Clip,
        logical: Clip,
        from: u32,
        to: u32,
        direction: u32,
    },
    /// Baked glyph run with non-empty coverage bounds.
    Glyphs {
        at: usize,
        len: usize,
        bounds: Clip,
        slot: u8,
        color: u32,
    },
    /// `count` adjacent TEX_QUADs of one coverage-only texture with the same
    /// modulate word and clip.
    AlphaQuads {
        at: usize,
        count: usize,
        handle: i32,
        modulate: u32,
        bounds: Clip,
        clip: Clip,
    },
    /// Axis-aligned color texture quad.
    TexQuad {
        at: usize,
        handle: i32,
        logical: Clip,
    },
    /// Two flat triangles forming one convex quad (TL, BL, BR, TR) that is
    /// no upright rectangle.
    TriPair {
        at: usize,
        quad: [Point; 4],
        color: u32,
        bounds: Clip,
    },
    /// `count` textured triangles forming one quad that samples
    /// `source_rect`.
    TexMesh {
        at: usize,
        count: usize,
        handle: i32,
        modulate: u32,
        source_rect: Rect,
        quad: [Point; 4],
        bounds: Clip,
    },
    /// One DrawList operation replayed by the core rasterizer.
    Cpu { at: usize, len: usize, clip: Clip },
}

impl PlanItem {
    /// The logical pixels the item may write.
    pub fn bounds(&self) -> Clip {
        match *self {
            PlanItem::Rect { logical, .. }
            | PlanItem::Gradient { logical, .. }
            | PlanItem::TexQuad { logical, .. } => logical,
            PlanItem::Rects { bounds, .. }
            | PlanItem::Glyphs { bounds, .. }
            | PlanItem::AlphaQuads { bounds, .. }
            | PlanItem::TriPair { bounds, .. }
            | PlanItem::TexMesh { bounds, .. } => bounds,
            PlanItem::Cpu { clip, .. } => clip,
        }
    }
}

/// Build the plan for `words` into `out` (cleared first). `scale` physical
/// pixels make a logical one, and `group` lets small rectangles share an
/// image. `None` means the DrawList is malformed.
pub(crate) fn build(
    res: &dyn RenderResources,
    textures: &mut Textures,
    words: &[u32],
    screen: Clip,
    scale: u32,
    group: bool,
    out: &mut Vec<PlanItem>,
) -> Option<()> {
    out.clear();
    let mut decoder = Decoder::new(words, screen);
    let mut pending: Option<Op<'_>> = None;
    loop {
        let op = match pending.take() {
            Some(op) => op,
            None => match decoder.next(res).ok()? {
                Some(op) => op,
                None => break,
            },
        };
        match op.code {
            spec::draw_op::RECT => {
                let mut count = 1usize;
                while let Some(next) = decoder.next(res).ok()? {
                    if next.code == spec::draw_op::RECT
                        && next.offset == op.offset + count * RECT_WORDS
                        && next.clip == op.clip
                    {
                        count += 1;
                    } else {
                        pending = Some(next);
                        break;
                    }
                }
                let run = &words[op.offset..op.offset + count * RECT_WORDS];
                plan_rects(run, op.offset, op.clip, scale, group, out);
            }
            spec::draw_op::GRAD_RECT => {
                if !op.bounds.is_empty() {
                    out.push(PlanItem::Gradient {
                        at: op.offset,
                        original: logical_rect(op.words[1], op.words[2]),
                        logical: op.bounds,
                        from: op.words[3],
                        to: op.words[4],
                        direction: op.words[5],
                    });
                }
            }
            spec::draw_op::GLYPH_RUN => {
                if !op.bounds.is_empty() {
                    out.push(PlanItem::Glyphs {
                        at: op.offset,
                        len: op.words.len(),
                        bounds: op.bounds,
                        slot: (op.words[1] & 0xff) as u8,
                        color: op.words[2],
                    });
                }
            }
            spec::draw_op::TEX_QUAD => {
                if op.bounds.is_empty() {
                    continue;
                }
                let handle = op.words[1] as i32;
                if res.texture(handle).is_none() {
                    out.push(cpu(&op));
                    continue;
                }
                if !textures.coverage_only(res, handle) {
                    out.push(PlanItem::TexQuad {
                        at: op.offset,
                        handle,
                        logical: op.bounds,
                    });
                    continue;
                }
                let modulate = op.words[8];
                let mut count = 1usize;
                let mut bounds = op.bounds;
                while let Some(next) = decoder.next(res).ok()? {
                    if next.code == spec::draw_op::TEX_QUAD
                        && next.offset == op.offset + count * TEX_QUAD_WORDS
                        && next.clip == op.clip
                        && next.words[1] as i32 == handle
                        && next.words[8] == modulate
                    {
                        bounds = bounds.union(next.bounds);
                        count += 1;
                    } else {
                        pending = Some(next);
                        break;
                    }
                }
                out.push(PlanItem::AlphaQuads {
                    at: op.offset,
                    count,
                    handle,
                    modulate,
                    bounds,
                    clip: op.clip,
                });
            }
            spec::draw_op::TRI => {
                if op.bounds.is_empty() {
                    continue;
                }
                let next = decoder.next(res).ok()?;
                if let Some(second) = next {
                    if let Some(item) = tri_pair(&op, &second) {
                        out.push(item);
                        continue;
                    }
                    pending = Some(second);
                }
                out.push(cpu(&op));
            }
            spec::draw_op::TEX_TRI => {
                let mut count = 1usize;
                let mut area = mesh::texture_area(op.words);
                let mut winding = mesh::winding(op.words);
                while let Some(next) = decoder.next(res).ok()? {
                    area += if next.code == spec::draw_op::TEX_TRI {
                        mesh::texture_area(next.words)
                    } else {
                        0.0
                    };
                    if next.code == spec::draw_op::TEX_TRI
                        && next.offset == op.offset + count * TEX_TRI_WORDS
                        && next.words[1] == op.words[1]
                        && next.words[11] == op.words[11]
                        && next.clip == op.clip
                        && area <= 1.001
                        && winding * mesh::winding(next.words) >= 0
                    {
                        // A mirrored image beside its original has the same
                        // texture and the same run: the winding ends it.
                        winding = if winding == 0 {
                            mesh::winding(next.words)
                        } else {
                            winding
                        };
                        count += 1;
                    } else {
                        pending = Some(next);
                        break;
                    }
                }
                tex_tris(res, textures, words, &op, count, out);
            }
            // Scissors are folded into every op's clip; native text has no
            // pixels on this target.
            _ => {}
        }
    }
    Some(())
}

/// An image whose left and right edges are vertical on screen: a rectangle or
/// an image turned around its vertical axis.
struct Upright {
    x: [f32; 2],
    top: [f32; 2],
    bottom: [f32; 2],
}

impl Upright {
    fn new([a, b, c, d]: [Point; 4]) -> Option<Upright> {
        if (a.x - b.x).abs() > 1 || (c.x - d.x).abs() > 1 {
            return None;
        }
        let side = |p: Point, q: Point| (p.x.min(q.x), p.x.max(q.x), p.y.min(q.y), p.y.max(q.y));
        let (mut left, mut right) = (side(a, b), side(c, d));
        if left.0 > right.0 {
            core::mem::swap(&mut left, &mut right);
        }
        (left.1 < right.0).then_some(Upright {
            x: [left.1 as f32, right.0 as f32],
            top: [left.2 as f32, right.2 as f32],
            bottom: [left.3 as f32, right.3 as f32],
        })
    }

    /// Top and bottom of the column at `x`.
    fn column(&self, x: i32) -> (f32, f32) {
        let t = (x as f32 - self.x[0]) / (self.x[1] - self.x[0]);
        let at = |edge: [f32; 2]| edge[0] + (edge[1] - edge[0]) * t;
        (at(self.top), at(self.bottom))
    }
}

/// Take the columns that a later opaque image covers off the projected images
/// below it. Images stacked side by side show a narrow strip each. A column
/// is covered only when the later image reaches its top and its bottom: half
/// a logical pixel is a physical row at a render scale of 2.
pub(crate) fn cut_covered(
    res: &dyn RenderResources,
    textures: &Textures,
    words: &[u32],
    plan: &mut [PlanItem],
) {
    for index in 0..plan.len() {
        let PlanItem::TexMesh { quad, bounds, .. } = plan[index] else {
            continue;
        };
        let Some(below) = Upright::new(quad) else {
            continue;
        };
        let mut left = bounds;
        for item in &plan[index + 1..] {
            let (handle, modulate, quad, clip) = match *item {
                PlanItem::TexMesh {
                    handle,
                    modulate,
                    quad,
                    bounds,
                    ..
                } => (handle, modulate, quad, bounds),
                PlanItem::TexQuad {
                    at,
                    handle,
                    logical,
                } => (
                    handle,
                    words[at + 8],
                    [
                        (logical.x0, logical.y0),
                        (logical.x0, logical.y1),
                        (logical.x1, logical.y1),
                        (logical.x1, logical.y0),
                    ]
                    .map(|(x, y)| Point { x, y }),
                    logical,
                ),
                _ => continue,
            };
            if clip.y0 > left.y0 || clip.y1 < left.y1 || modulate >> 24 != 255 {
                continue;
            }
            let Some(above) = Upright::new(quad) else {
                continue;
            };
            // The outermost columns of an image blend with what is below.
            let x0 = left.x0.max(clip.x0.max(above.x[0] as i32) + 1);
            let x1 = left.x1.min(clip.x1.min(above.x[1] as i32) - 1);
            let covered = x0 < x1
                && (x0 == left.x0 || x1 == left.x1)
                && [x0, x1].into_iter().all(|x| {
                    let (over, under) = (above.column(x), below.column(x));
                    over.0 <= under.0 && over.1 >= under.1
                });
            if covered && textures.opaque(res, handle) {
                if x0 == left.x0 {
                    left.x0 = x1;
                } else {
                    left.x1 = x0;
                }
            }
        }
        if let PlanItem::TexMesh { bounds, .. } = &mut plan[index] {
            *bounds = left;
        }
    }
}

fn cpu(op: &Op<'_>) -> PlanItem {
    PlanItem::Cpu {
        at: op.offset,
        len: op.words.len(),
        clip: op.bounds,
    }
}

enum Pair {
    Item(PlanItem),
    Software,
    None,
}

fn tri_pair(first: &Op<'_>, second: &Op<'_>) -> Option<PlanItem> {
    if second.code != spec::draw_op::TRI || second.clip != first.clip {
        return None;
    }
    let a = first.words;
    let b = second.words;
    let color = a[4];
    if a[5] != color || a[6] != color || b[4] != color || b[5] != color || b[6] != color {
        return None;
    }
    let quad = collect_solid_quad(a, b)?;
    let quad_bounds = point_bounds(quad);
    let axis_aligned = quad.iter().all(|point| {
        (point.x == quad_bounds.x0 || point.x == quad_bounds.x1)
            && (point.y == quad_bounds.y0 || point.y == quad_bounds.y1)
    });
    let bounds = quad_bounds.intersect(first.clip);
    // Z-only 2.5D projection and scaleX keep a solid card face upright.
    Some(if axis_aligned {
        PlanItem::Rect {
            logical: bounds,
            color,
        }
    } else {
        PlanItem::TriPair {
            at: first.offset,
            quad,
            color,
            bounds,
        }
    })
}

/// Plan `count` consecutive TEX_TRIs that share a texture, a modulate word
/// and a clip.
fn tex_tris(
    res: &dyn RenderResources,
    textures: &mut Textures,
    words: &[u32],
    first: &Op<'_>,
    count: usize,
    out: &mut Vec<PlanItem>,
) {
    let handle = first.words[1] as i32;
    let run = &words[first.offset..first.offset + count * TEX_TRI_WORDS];
    let mesh = |start: usize, count, source_rect, quad: [Point; 4]| PlanItem::TexMesh {
        at: first.offset + start * TEX_TRI_WORDS,
        count,
        handle,
        modulate: first.words[11],
        source_rect,
        quad,
        bounds: point_bounds(quad).intersect(first.clip),
    };
    if count > 2 && !textures.coverage_only(res, handle) {
        if let Some((source_rect, quad)) = res
            .texture(handle)
            .and_then(|view| mesh::recover(&view, run, first.clip))
        {
            out.push(mesh(0, count, source_rect, quad));
            return;
        }
    }
    let op = |index: usize| {
        let at = index * TEX_TRI_WORDS;
        Op::tex_tri(&run[at..at + TEX_TRI_WORDS], first.offset + at, first.clip)
    };
    let mut index = 0;
    while index < count {
        let a = op(index);
        index += 1;
        if a.bounds.is_empty() {
            continue;
        }
        let Some(b) = (index < count).then(|| op(index)) else {
            out.push(cpu(&a));
            continue;
        };
        match tex_tri_pair(res, &a, &b) {
            Pair::Item(item) => out.push(item),
            Pair::Software => {
                // Two triangles of a slightly turned image.
                let pair = &run[(index - 1) * TEX_TRI_WORDS..(index + 1) * TEX_TRI_WORDS];
                match res
                    .texture(handle)
                    .filter(|_| !textures.coverage_only(res, handle))
                    .and_then(|view| mesh::recover(&view, pair, first.clip))
                {
                    Some((source_rect, quad)) => out.push(mesh(index - 1, 2, source_rect, quad)),
                    None => {
                        out.push(cpu(&a));
                        out.push(cpu(&b));
                    }
                }
            }
            Pair::None => {
                out.push(cpu(&a));
                continue;
            }
        }
        index += 1;
    }
}

fn tex_tri_pair(res: &dyn RenderResources, first: &Op<'_>, second: &Op<'_>) -> Pair {
    let a = first.words;
    let b = second.words;
    let Some(unordered) = collect_texture_quad(a, b) else {
        return Pair::None;
    };
    let Some(view) = res.texture(a[1] as i32) else {
        return Pair::Software;
    };
    let Some((source_rect, quad)) = order_texture_quad(&view, unordered) else {
        return Pair::Software;
    };
    let quad = quad.map(|vertex| Point {
        x: vertex.x,
        y: vertex.y,
    });
    Pair::Item(PlanItem::TexMesh {
        at: first.offset,
        count: 2,
        handle: a[1] as i32,
        modulate: a[11],
        source_rect,
        quad,
        bounds: point_bounds(quad).intersect(first.clip),
    })
}
