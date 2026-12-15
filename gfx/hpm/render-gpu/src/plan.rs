//! Single-pass DrawList planner per frame.

use alloc::vec::Vec;

use pocket_drivers::RenderResources;
use pocket_spec as spec;

use crate::caps::Capabilities;
use crate::geom::{logical_rect, point_bounds, Clip, Point, Rect};
use crate::mesh::{self, TEX_TRI_WORDS};
use crate::ops::{Decoder, Op};
use crate::quad::{
    collect_solid_quad, collect_texture_quad, order_texture_quad, texture_quad_bounds,
};
use crate::textures::Textures;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PlanItem {
    Rect {
        logical: Clip,
        color: u32,
    },
    Gradient {
        at: usize,
        original: Clip,
        logical: Clip,
        from: u32,
        to: u32,
        direction: u32,
        clip: Clip,
    },
    Glyphs {
        at: usize,
        len: usize,
        bounds: Clip,
        slot: u8,
        color: u32,
        clip: Clip,
    },
    AlphaQuads {
        at: usize,
        count: usize,
        handle: i32,
        modulate: u32,
        bounds: Clip,
        clip: Clip,
    },
    TexQuad {
        at: usize,
        handle: i32,
        logical: Clip,
        clip: Clip,
    },
    TriPair {
        at: usize,
        quad: [Point; 4],
        color: u32,
        bounds: Clip,
        axis_aligned: bool,
        clip: Clip,
    },
    TexMesh {
        at: usize,
        count: usize,
        handle: i32,
        modulate: u32,
        source_rect: Rect,
        quad: [Point; 4],
        bounds: Clip,
        clip: Clip,
    },
    Cpu {
        at: usize,
        len: usize,
        clip: Clip,
    },
}

pub(crate) fn build(
    res: &dyn RenderResources,
    textures: &mut Textures,
    caps: &Capabilities,
    words: &[u32],
    screen: Clip,
    out: &mut Vec<PlanItem>,
) -> Option<()> {
    out.clear();
    let hw_modulated_blit = caps.blit && caps.blit_modulate && caps.portable_textures;
    let clip_area = |c: Clip| -> u64 {
        if c.is_empty() {
            0
        } else {
            (c.x1 - c.x0) as u64 * (c.y1 - c.y0) as u64
        }
    };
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
                if !op.bounds.is_empty() {
                    out.push(PlanItem::Rect {
                        logical: op.bounds,
                        color: op.words[3],
                    });
                }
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
                        clip: op.clip,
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
                        clip: op.clip,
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
                if hw_modulated_blit || !textures.coverage_only(res, handle) {
                    out.push(PlanItem::TexQuad {
                        at: op.offset,
                        handle,
                        logical: op.bounds,
                        clip: op.clip,
                    });
                    continue;
                }
                let modulate = op.words[8];
                let mut count = 1usize;
                let mut bounds = op.bounds;
                let mut sum_area = clip_area(op.bounds);
                while let Some(next) = decoder.next(res).ok()? {
                    if next.code == spec::draw_op::TEX_QUAD
                        && next.words[1] as i32 == handle
                        && next.words[8] == modulate
                        && next.clip == op.clip
                    {
                        let merged = bounds.union(next.bounds);
                        let next_sum = sum_area.saturating_add(clip_area(next.bounds));
                        if clip_area(merged) <= next_sum.saturating_mul(2) {
                            bounds = merged;
                            sum_area = next_sum;
                            count += 1;
                            continue;
                        }
                    }
                    pending = Some(next);
                    break;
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
                tex_tris(res, words, &op, count, out);
            }
            _ => {}
        }
    }
    Some(())
}

fn cpu(op: &Op<'_>) -> PlanItem {
    PlanItem::Cpu {
        at: op.offset,
        len: op.words.len(),
        clip: op.clip,
    }
}

fn tri_pair(first: &Op<'_>, second: &Op<'_>) -> Option<PlanItem> {
    if second.code != spec::draw_op::TRI
        || second.offset != first.offset + 7
        || second.clip != first.clip
        || second.bounds.is_empty()
    {
        return None;
    }
    let color = first.words[4];
    if first.words[5] != color
        || first.words[6] != color
        || second.words[4] != color
        || second.words[5] != color
        || second.words[6] != color
    {
        return None;
    }
    let quad = collect_solid_quad(first.words, second.words)?;
    let bounds = point_bounds(quad).intersect(first.clip);
    if bounds.is_empty() {
        return None;
    }
    let axis_aligned = quad
        .iter()
        .all(|p| (p.x == bounds.x0 || p.x == bounds.x1) && (p.y == bounds.y0 || p.y == bounds.y1));
    Some(PlanItem::TriPair {
        at: first.offset,
        quad,
        color,
        bounds,
        axis_aligned,
        clip: first.clip,
    })
}

fn tex_tris(
    res: &dyn RenderResources,
    words: &[u32],
    first: &Op<'_>,
    count: usize,
    out: &mut Vec<PlanItem>,
) {
    let handle = first.words[1] as i32;
    let modulate = first.words[11];
    let run = &words[first.offset..first.offset + count * TEX_TRI_WORDS];
    if count >= 2 {
        if let Some(view) = res.texture(handle) {
            if count == 2 {
                if let Some(vertices) =
                    collect_texture_quad(&run[..TEX_TRI_WORDS], &run[TEX_TRI_WORDS..])
                {
                    if let Some((source_rect, ordered)) = order_texture_quad(&view, vertices) {
                        let bounds = texture_quad_bounds(ordered).intersect(first.clip);
                        if !bounds.is_empty() {
                            out.push(PlanItem::TexMesh {
                                at: first.offset,
                                count: 2,
                                handle,
                                modulate,
                                source_rect,
                                quad: ordered.map(|v| Point { x: v.x, y: v.y }),
                                bounds,
                                clip: first.clip,
                            });
                            return;
                        }
                    }
                }
            }
            if let Some((source_rect, quad)) = mesh::recover(&view, run, first.clip) {
                let bounds = point_bounds(quad).intersect(first.clip);
                if !bounds.is_empty() {
                    out.push(PlanItem::TexMesh {
                        at: first.offset,
                        count,
                        handle,
                        modulate,
                        source_rect,
                        quad,
                        bounds,
                        clip: first.clip,
                    });
                    return;
                }
            }
        }
    }
    for index in 0..count {
        let offset = first.offset + index * TEX_TRI_WORDS;
        let op = Op::tex_tri(&words[offset..offset + TEX_TRI_WORDS], offset, first.clip);
        if !op.bounds.is_empty() {
            out.push(cpu(&op));
        }
    }
}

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

    fn column(&self, x: i32) -> (f32, f32) {
        let t = (x as f32 - self.x[0]) / (self.x[1] - self.x[0]);
        let at = |edge: [f32; 2]| edge[0] + (edge[1] - edge[0]) * t;
        (at(self.top), at(self.bottom))
    }
}

/// Remove columns of an upright projected image that a later opaque image covers.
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
                    clip,
                } => {
                    let clip = logical.intersect(clip);
                    let quad = [
                        Point {
                            x: clip.x0,
                            y: clip.y0,
                        },
                        Point {
                            x: clip.x0,
                            y: clip.y1,
                        },
                        Point {
                            x: clip.x1,
                            y: clip.y1,
                        },
                        Point {
                            x: clip.x1,
                            y: clip.y0,
                        },
                    ];
                    (handle, words[at + 8], quad, clip)
                }
                _ => continue,
            };
            if modulate >> 24 != 255 || !textures.opaque(res, handle) {
                continue;
            }
            let Some(above) = Upright::new(quad) else {
                continue;
            };
            let cover = |x: i32| {
                let (top, bottom) = below.column(x);
                let (ctop, cbottom) = above.column(x);
                let x = x as f32;
                x >= above.x[0]
                    && x < above.x[1]
                    && ctop <= top.max(left.y0 as f32)
                    && cbottom >= bottom.min(left.y1 as f32)
                    && clip.y0 as f32 <= top.max(left.y0 as f32)
                    && clip.y1 as f32 >= bottom.min(left.y1 as f32)
            };
            if cover(left.x0) {
                let edge = (above.x[1] as i32).min(clip.x1);
                if edge > left.x0 && cover(edge - 1) {
                    left.x0 = edge.min(left.x1);
                }
            }
            if left.x0 < left.x1 && cover(left.x1 - 1) {
                let edge = (above.x[0] as i32).max(clip.x0);
                if edge < left.x1 && cover(edge) {
                    left.x1 = edge.max(left.x0);
                }
            }
            if left.is_empty() {
                break;
            }
        }
        if let PlanItem::TexMesh { bounds, .. } = &mut plan[index] {
            *bounds = left;
        }
    }
}
