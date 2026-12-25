//! Single-pass DrawList planner per frame.

use alloc::vec::Vec;

use pocket_drivers::RenderResources;
use pocket_spec as spec;

use crate::geom::{logical_rect, point_bounds, Clip, Point, Rect};
use crate::ops::{Decoder, Op};
use crate::quad::{
    collect_solid_quad, collect_texture_quad, order_texture_quad, texture_quad_bounds,
};
use crate::textures::Textures;

pub(crate) const TEX_TRI_WORDS: usize = 12;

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
    TexTriPair {
        at: usize,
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
    words: &[u32],
    screen: Clip,
    out: &mut Vec<PlanItem>,
) -> Option<()> {
    out.clear();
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
                if !textures.coverage_only(res, handle) {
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
                if op.bounds.is_empty() {
                    continue;
                }
                let next = decoder.next(res).ok()?;
                if let Some(second) = next {
                    if let Some(item) = tex_tri_pair(res, &op, &second) {
                        out.push(item);
                        continue;
                    }
                    pending = Some(second);
                }
                out.push(cpu(&op));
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

fn tex_tri_pair(res: &dyn RenderResources, first: &Op<'_>, second: &Op<'_>) -> Option<PlanItem> {
    if second.code != spec::draw_op::TEX_TRI
        || second.offset != first.offset + TEX_TRI_WORDS
        || second.words[1] != first.words[1]
        || second.words[11] != first.words[11]
        || second.clip != first.clip
        || second.bounds.is_empty()
    {
        return None;
    }
    let handle = first.words[1] as i32;
    let view = res.texture(handle)?;
    let vertices = collect_texture_quad(first.words, second.words)?;
    let (source_rect, ordered) = order_texture_quad(&view, vertices)?;
    let bounds = texture_quad_bounds(ordered).intersect(first.clip);
    if bounds.is_empty() {
        return None;
    }
    Some(PlanItem::TexTriPair {
        at: first.offset,
        handle,
        modulate: first.words[11],
        source_rect,
        quad: ordered.map(|v| Point { x: v.x, y: v.y }),
        bounds,
        clip: first.clip,
    })
}
