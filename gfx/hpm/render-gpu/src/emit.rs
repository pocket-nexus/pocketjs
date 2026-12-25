//! Turn one frame's plan into executor commands for one damage region.
//!
//! Every item is clipped to the region, checked against the executor's
//! capabilities and thresholds, and either submitted as a [`Cmd`] or appended
//! to a CPU batch. Consecutive CPU items share one `pocket-raster` dispatch
//! into an executor-owned RGB565 tile copied via `TileOut` / `TileIn` with
//! fences around the CPU writes, preserving strict painter order.

use alloc::vec::Vec;

use pocket_drivers::{RenderResources, TexView};
use pocket_raster::render_scaled_rgb565_window_over;
use pocket_spec as spec;

use crate::caps::Capabilities;
use crate::cmd::{Bounds, Cmd, Filter, MaskId, MaskRef, Mirror, TileId};
use crate::executor::Executor;
use crate::geom::{
    align_up, channels, logical_rect, pack_wh, pack_xy, physical_rect, Clip, Point, Rect,
};
use crate::mask::{alpha_quad_into_mask, composite_glyph_run, fill_mask_window, QuadEdges};
use crate::mesh::TEX_TRI_WORDS;
use crate::plan::PlanItem;
use crate::quad::{axis_aligned_texture_rect, texture_source_rect, texture_subtexel_rect};
use crate::renderer::RenderStats;
use crate::textures::Textures;

/// A8 planes the emitter alternates between so CPU mask construction overlaps
/// an in-flight blend of the other plane.
pub(crate) const MASK_PLANES: u8 = 2;

/// RGB565 tiles the emitter alternates between for CPU fallback.
pub(crate) const CPU_TILES: u8 = 2;

/// Per-frame state shared across damage regions.
pub(crate) struct Context<'r, E: Executor> {
    pub executor: &'r mut E,
    pub textures: &'r mut Textures,
    pub res: &'r dyn RenderResources,
    pub caps: Capabilities,
    pub scale: u32,
    /// Logical viewport stored by the target.
    pub surface: Clip,
    pub submission: u64,
    pub stats: &'r mut RenderStats,
    pub fallback: &'r mut Vec<u32>,
    pub mask_index: &'r mut u8,
    /// Logical union of every op in the pending CPU batch.
    pub cpu_bounds: Clip,
    /// Planes referenced by a `BlendA8` submitted since the last fence.
    pub mask_pending: [bool; MASK_PLANES as usize],
    /// Byte bump-allocation cursor inside each A8 plane.
    pub mask_cursor: [u32; MASK_PLANES as usize],
    pub tile_index: u8,
    /// True if a submitted command reads borrowed (unowned) texture memory.
    pub borrowed_used: bool,
}

impl<'r, E: Executor> Context<'r, E> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        executor: &'r mut E,
        textures: &'r mut Textures,
        res: &'r dyn RenderResources,
        scale: u32,
        surface: Clip,
        submission: u64,
        stats: &'r mut RenderStats,
        fallback: &'r mut Vec<u32>,
        mask_index: &'r mut u8,
    ) -> Self {
        fallback.clear();
        let caps = executor.caps();
        Self {
            executor,
            textures,
            res,
            caps,
            scale,
            surface,
            submission,
            stats,
            fallback,
            mask_index,
            cpu_bounds: Clip::empty(),
            mask_pending: [false; MASK_PLANES as usize],
            mask_cursor: [0; MASK_PLANES as usize],
            tile_index: 0,
            borrowed_used: false,
        }
    }

    fn local(&self, clip: Clip) -> Rect {
        physical_rect(clip.intersect(self.surface), self.scale)
    }

    fn fence(&mut self) -> Option<()> {
        self.executor.fence().ok()?;
        self.stats.fences += 1;
        self.mask_pending = [false; MASK_PLANES as usize];
        self.mask_cursor = [0; MASK_PLANES as usize];
        Some(())
    }

    /// Sub-allocate `required` bytes (aligned to `align`) inside the current A8
    /// plane, only advancing to the next plane (and fencing if still in flight)
    /// when the current plane cannot hold the new mask.
    fn alloc_mask(&mut self, required: u32, align: u32) -> Option<(MaskId, u32)> {
        let capacity = self.caps.mask_bytes;
        if required > capacity {
            return None;
        }
        let cur = *self.mask_index as usize;
        // Isolate consecutive sub-allocated masks on separate 64-byte L1 cache
        // lines when the backing plane sits in cached SDRAM.
        let slot_align = align.max(64).min(capacity.max(1));
        let start = align_up(self.mask_cursor[cur], slot_align);
        if let Some(end) = start.checked_add(required) {
            if end <= capacity {
                self.mask_cursor[cur] = end;
                return Some((MaskId(cur as u8), start));
            }
        }
        let next = (*self.mask_index + 1) % MASK_PLANES;
        *self.mask_index = next;
        let next_idx = next as usize;
        if self.mask_pending[next_idx] {
            self.fence()?;
        } else if self.mask_pending[cur] {
            self.executor.flush().ok()?;
        }
        self.mask_cursor[next_idx] = required;
        Some((MaskId(next), 0))
    }

    /// Append one DrawList op to the pending CPU batch under `clip`.
    fn push_cpu(&mut self, words: &[u32], at: usize, len: usize, clip: Clip) {
        if clip.is_empty() {
            return;
        }
        self.push_cpu_words(&words[at..at + len], clip);
        self.stats.software_ops += 1;
        self.stats.software_words += len as u32;
    }

    fn push_cpu_words(&mut self, op: &[u32], clip: Clip) {
        self.fallback.push(spec::draw_op::SCISSOR);
        self.fallback.push(pack_xy(clip.x0, clip.y0));
        self.fallback
            .push(pack_wh(clip.x1 - clip.x0, clip.y1 - clip.y0));
        self.fallback.extend_from_slice(op);
        self.fallback.push(spec::draw_op::SCISSOR_POP);
        self.cpu_bounds = self.cpu_bounds.union(clip);
    }

    /// Render the pending CPU batch through tile round-trips.
    fn flush_cpu(&mut self) -> Option<()> {
        if self.fallback.is_empty() {
            return Some(());
        }
        let bounds = self.cpu_bounds.intersect(self.surface);
        if bounds.is_empty() {
            self.fallback.clear();
            self.cpu_bounds = Clip::empty();
            return Some(());
        }
        let scale = self.scale;
        let capacity = self.caps.tile_pixels;
        let limit = self.caps.coordinate_limit;
        let mut visit = |band: Clip| -> Option<()> {
            let local = self.local(band);
            let tile = TileId(self.tile_index);
            self.tile_index = (self.tile_index + 1) % CPU_TILES;
            self.executor
                .submit(&[Cmd::TileOut { tile, src: local }])
                .ok()?;
            self.fence()?;
            let pixels = local.area() as usize;
            let plane = self.executor.tile_mut(tile);
            if plane.len() < pixels {
                return None;
            }
            render_scaled_rgb565_window_over(
                self.res,
                self.fallback,
                &mut plane[..pixels],
                scale,
                band,
            );
            self.executor
                .submit(&[Cmd::TileIn { tile, dst: local }])
                .ok()?;
            self.stats.cpu_tiles += 1;
            self.stats.cpu_tile_pixels += local.area();
            Some(())
        };
        for_each_band(bounds, scale, Some(capacity), limit, &mut visit)?;
        self.fallback.clear();
        self.cpu_bounds = Clip::empty();
        Some(())
    }

    fn submit(&mut self, cmd: Cmd) -> Option<()> {
        self.flush_cpu()?;
        if let Cmd::BlendA8 { mask, .. } = cmd {
            self.mask_pending[mask.mask.0 as usize] = true;
        }
        self.executor.submit(&[cmd]).ok()
    }

    /// Clear `region` to black before replaying the DrawList into it.
    fn clear_region(&mut self, region: Clip) -> Option<()> {
        let physical = self.local(region);
        if physical.is_empty() {
            return Some(());
        }
        if self.caps.fill_opaque && physical.area() >= self.caps.thresholds.min_fill {
            self.fill(region, [0, 0, 0], 255)?;
        } else {
            let clear = [
                spec::draw_op::RECT,
                pack_xy(region.x0, region.y0),
                pack_wh(region.x1 - region.x0, region.y1 - region.y0),
                0xff00_0000,
            ];
            self.push_cpu_words(&clear, region);
        }
        Some(())
    }

    /// Whether `item` leaves nothing visible below it inside `region`.
    fn hides(&self, words: &[u32], item: &PlanItem, region: Clip) -> bool {
        let (bounds, opaque) = match *item {
            PlanItem::Rect { logical, color } => (logical, color >> 24 == 255),
            PlanItem::Gradient {
                logical, from, to, ..
            } => (logical, from >> 24 == 255 && to >> 24 == 255),
            PlanItem::TexQuad {
                at,
                handle,
                logical,
                clip,
            } => (
                logical.intersect(clip),
                words[at + 8] >> 24 == 255 && self.textures.opaque(self.res, handle),
            ),
            _ => return false,
        };
        opaque && bounds.intersect(region) == region
    }

    /// Emit every plan item that touches `region`, then flush any CPU batch.
    pub(crate) fn emit_region(
        &mut self,
        words: &[u32],
        plan: &[PlanItem],
        region: Clip,
    ) -> Option<()> {
        let first = plan
            .iter()
            .rposition(|item| self.hides(words, item, region));
        if first.is_none() {
            self.clear_region(region)?;
        }
        for item in &plan[first.unwrap_or(0)..] {
            match *item {
                PlanItem::Rect { logical, color } => {
                    let logical = logical.intersect(region);
                    if logical.is_empty() {
                        continue;
                    }
                    self.rect(logical, color)?;
                }
                PlanItem::Gradient {
                    at,
                    original,
                    logical,
                    from,
                    to,
                    direction,
                    clip,
                } => {
                    let logical = logical.intersect(region);
                    if logical.is_empty() {
                        continue;
                    }
                    if !self.gradient(original, logical, from, to, direction)? {
                        self.push_cpu(words, at, 6, clip.intersect(region));
                    }
                }
                PlanItem::Glyphs {
                    at,
                    len,
                    bounds,
                    slot,
                    color,
                    clip,
                } => {
                    let bounds = bounds.intersect(region);
                    if bounds.is_empty() {
                        continue;
                    }
                    let op = &words[at..at + len];
                    if !self.glyphs(op, bounds, slot, color)? {
                        self.push_cpu(words, at, len, clip.intersect(region));
                    }
                }
                PlanItem::AlphaQuads {
                    at,
                    count,
                    handle,
                    modulate,
                    bounds,
                    clip,
                } => {
                    let bounds = bounds.intersect(region);
                    if bounds.is_empty() {
                        continue;
                    }
                    let clip = clip.intersect(region);
                    if !self.alpha_quads(words, at, count, handle, modulate, bounds, clip)? {
                        for index in 0..count {
                            self.push_cpu(words, at + index * 9, 9, clip);
                        }
                    }
                }
                PlanItem::TexQuad {
                    at,
                    handle,
                    logical,
                    clip,
                } => {
                    let logical = logical.intersect(clip).intersect(region);
                    if logical.is_empty() {
                        continue;
                    }
                    let op = &words[at..at + 9];
                    if !self.tex_quad(op, handle, logical)?
                        && !(self.textures.coverage_only(self.res, handle)
                            && self.alpha_quads(words, at, 1, handle, op[8], logical, logical)?)
                    {
                        self.push_cpu(words, at, 9, logical);
                    }
                }
                PlanItem::TriPair {
                    at,
                    quad,
                    color,
                    bounds,
                    axis_aligned,
                    clip,
                } => {
                    let bounds = bounds.intersect(region);
                    if bounds.is_empty() {
                        continue;
                    }
                    if !self.tri_pair(quad, color, bounds, axis_aligned)? {
                        let clip = clip.intersect(bounds);
                        self.push_cpu(words, at, 7, clip);
                        self.push_cpu(words, at + 7, 7, clip);
                    }
                }
                PlanItem::TexMesh {
                    at,
                    count,
                    handle,
                    modulate,
                    source_rect,
                    quad,
                    bounds,
                    clip,
                } => {
                    let bounds = bounds.intersect(region);
                    if bounds.is_empty() {
                        continue;
                    }
                    if !self.tex_mesh(handle, modulate, source_rect, quad, bounds)? {
                        let clip = clip.intersect(bounds);
                        for index in 0..count {
                            let at = at + index * TEX_TRI_WORDS;
                            self.push_cpu(words, at, TEX_TRI_WORDS, clip);
                        }
                    }
                }
                PlanItem::Cpu { at, len, clip } => {
                    self.push_cpu(words, at, len, clip.intersect(region));
                }
            }
        }
        self.flush_cpu()
    }

    fn rect(&mut self, logical: Clip, color: u32) -> Option<()> {
        let (r, g, b, a) = channels(color);
        if a == 0 {
            return Some(());
        }
        let rect = self.local(logical);
        let rgb = [r as u8, g as u8, b as u8];
        let opaque = a == 255;
        let threshold = if opaque {
            self.caps.thresholds.min_fill
        } else {
            self.caps.thresholds.min_blend
        };
        let hardware_fill = if opaque {
            self.caps.fill_opaque
        } else {
            self.caps.fill_alpha
        };
        if hardware_fill && rect.area() >= threshold {
            return self.fill(logical, rgb, a as u8);
        }
        if !opaque && self.caps.a8_blend && rect.area() >= self.caps.thresholds.min_blend {
            let alpha = a as u8;
            return self.blend_a8(logical, rgb, |plane, stride, window, _band| {
                fill_mask_window(plane, stride, window, alpha);
            });
        }
        let op = [
            spec::draw_op::RECT,
            pack_xy(logical.x0, logical.y0),
            pack_wh(logical.x1 - logical.x0, logical.y1 - logical.y0),
            color,
        ];
        self.push_cpu_words(&op, logical);
        self.stats.software_ops += 1;
        self.stats.software_words += 4;
        Some(())
    }

    /// Fill the logical `bounds`, split into pieces that fit the executor's
    /// coordinate limit.
    fn fill(&mut self, bounds: Clip, color: [u8; 3], alpha: u8) -> Option<()> {
        let limit = self.caps.coordinate_limit;
        let scale = self.scale;
        let mut visit = |piece: Clip| -> Option<()> {
            let dst = self.local(piece);
            if dst.is_empty() {
                return Some(());
            }
            let cmd = if alpha == 255 {
                Cmd::Fill { dst, color }
            } else {
                Cmd::FillAlpha { dst, color, alpha }
            };
            self.submit(cmd)?;
            self.stats.gpu_fills += 1;
            Some(())
        };
        for_each_band(bounds, scale, None, limit, &mut visit)
    }

    fn addressable(&self, rect: Rect) -> bool {
        rect.w <= self.caps.coordinate_limit && rect.h <= self.caps.coordinate_limit
    }

    /// Blend one A8 run covering logical `bounds`, honoring `mask_row_align`
    /// and splitting into bands that fit each executor A8 plane.
    fn blend_a8(
        &mut self,
        bounds: Clip,
        color: [u8; 3],
        compose: impl Fn(&mut [u8], u32, Rect, Clip),
    ) -> Option<()> {
        if self.local(bounds).is_empty() {
            return Some(());
        }
        // Drain any pending CPU fallback ops before allocating mask offsets so
        // `submit(Cmd::BlendA8)` cannot trigger a mid-allocation fence.
        self.flush_cpu()?;
        let capacity = self.caps.mask_bytes;
        let row_align = self.caps.mask_row_align.max(1);
        let scale = self.scale;
        let limit = self.caps.coordinate_limit;
        let mut bands = 0u32;
        let mut visit = |band: Clip| -> Option<()> {
            let window = self.local(band);
            let stride = align_up(window.w, row_align);
            let required = stride.checked_mul(window.h)?;
            let (mask, offset) = self.alloc_mask(required, row_align)?;
            let plane = self.executor.mask_mut(mask);
            let start = offset as usize;
            let end = start.checked_add(required as usize)?;
            if plane.len() < end {
                return None;
            }
            compose(&mut plane[start..end], stride, window, band);
            self.submit(Cmd::BlendA8 {
                dst: window,
                mask: MaskRef {
                    mask,
                    offset,
                    stride,
                },
                color,
                alpha: 255,
            })?;
            self.stats.gpu_blends += 1;
            bands += 1;
            Some(())
        };
        for_each_mask_band(bounds, scale, capacity, row_align, limit, &mut visit)?;
        if bands > 1 {
            self.stats.mask_bands += bands;
        }
        Some(())
    }

    fn gradient(
        &mut self,
        original: Clip,
        logical: Clip,
        from: u32,
        to: u32,
        direction: u32,
    ) -> Option<bool> {
        if !self.caps.gradient {
            return Some(false);
        }
        let clipped = logical != original || original.intersect(self.surface) != original;
        if clipped && !self.caps.gradient_clip {
            return Some(false);
        }
        let (_, _, _, from_alpha) = channels(from);
        let (_, _, _, to_alpha) = channels(to);
        if from_alpha == 0 && to_alpha == 0 {
            return Some(true);
        }
        if (from_alpha != 255 || to_alpha != 255) && !self.caps.gradient_alpha {
            return Some(false);
        }
        if ![
            spec::GradDir::ToBottom,
            spec::GradDir::ToTop,
            spec::GradDir::ToRight,
            spec::GradDir::ToLeft,
        ]
        .iter()
        .any(|known| *known as u32 == direction)
        {
            return Some(false);
        }
        let clip_rect = self.local(logical);
        if clip_rect.is_empty()
            || clip_rect.area() < self.caps.thresholds.min_gradient
            || !self.addressable(clip_rect)
        {
            return Some(false);
        }
        let scale = self.scale as i32;
        let bounds = Bounds {
            x0: (original.x0 - self.surface.x0).checked_mul(scale)?,
            y0: (original.y0 - self.surface.y0).checked_mul(scale)?,
            x1: (original.x1 - self.surface.x0).checked_mul(scale)?,
            y1: (original.y1 - self.surface.y0).checked_mul(scale)?,
        };
        if bounds.x1 <= bounds.x0 || bounds.y1 <= bounds.y0 {
            return Some(true);
        }
        self.submit(Cmd::Gradient {
            bounds,
            clip: clip_rect,
            from,
            to,
            direction,
        })?;
        self.stats.gpu_gradients += 1;
        Some(true)
    }

    fn glyphs(&mut self, op: &[u32], bounds: Clip, slot: u8, color: u32) -> Option<bool> {
        let (r, g, b, a) = channels(color);
        if a == 0 {
            return Some(true);
        }
        let res = self.res;
        let Some(atlas) = res.font_atlas(slot) else {
            return Some(true);
        };
        let rect = self.local(bounds);
        if !self.caps.a8_blend || rect.is_empty() || rect.area() < self.caps.thresholds.min_blend {
            return Some(false);
        }
        let scale = self.scale;
        self.blend_a8(
            bounds,
            [r as u8, g as u8, b as u8],
            |plane, stride, window, band| {
                fill_mask_window(plane, stride, window, 0);
                composite_glyph_run(
                    &atlas,
                    op,
                    physical_rect(band, scale),
                    scale,
                    a,
                    plane,
                    stride,
                    window,
                );
            },
        )?;
        Some(true)
    }

    #[allow(clippy::too_many_arguments)]
    fn alpha_quads(
        &mut self,
        words: &[u32],
        at: usize,
        count: usize,
        handle: i32,
        modulate: u32,
        bounds: Clip,
        clip: Clip,
    ) -> Option<bool> {
        let (r, g, b, a) = channels(modulate);
        if a == 0 {
            return Some(true);
        }
        let res = self.res;
        let Some(view) = res.texture(handle) else {
            return Some(false);
        };
        let rect = self.local(bounds);
        if !self.caps.a8_blend || rect.is_empty() || rect.area() < self.caps.thresholds.min_blend {
            return Some(false);
        }
        let scale = self.scale;
        self.blend_a8(
            bounds,
            [r as u8, g as u8, b as u8],
            |plane, stride, window, band| {
                fill_mask_window(plane, stride, window, 0);
                let band_clip = clip.intersect(band);
                for index in 0..count {
                    let op = &words[at + index * 9..at + index * 9 + 9];
                    alpha_quad_into_mask(
                        &view, op, band_clip, scale, plane, stride, a as u8, window,
                    );
                }
            },
        )?;
        Some(true)
    }

    fn tex_quad(&mut self, op: &[u32], handle: i32, logical: Clip) -> Option<bool> {
        let res = self.res;
        let Some(view) = res.texture(handle) else {
            return Some(false);
        };
        let modulate = op[8];
        let destination_clip = self.local(logical);
        if destination_clip.is_empty() {
            return Some(true);
        }
        if destination_clip.area() < self.caps.thresholds.min_blit
            || !self.addressable(destination_clip)
        {
            return Some(false);
        }
        let (_, _, _, alpha) = channels(modulate);
        if alpha == 0 {
            return Some(true);
        }
        let original = logical_rect(op[2], op[3]);
        let full_destination = self.local(original);
        let full = (original.intersect(self.surface) == original
            && self.addressable(full_destination))
        .then(|| texture_source_rect(&view, op, original))
        .flatten()
        .map(|source| (source, full_destination));
        if let Some(((source_rect, mirror_x, mirror_y), destination)) = full.or_else(|| {
            texture_source_rect(&view, op, logical).map(|source| (source, destination_clip))
        }) {
            let Some(texture) = self.blit_texture(handle, &view, modulate, false, mirror_y)? else {
                return Some(false);
            };
            self.submit(Cmd::Blit {
                texture,
                src_rect: source_rect,
                subtexel: None,
                dst: destination,
                clip: destination_clip,
                mirror: Mirror {
                    x: mirror_x,
                    y: mirror_y,
                },
                modulate,
                filter: filter(&view),
            })?;
            self.stats.gpu_copies += 1;
            return Some(true);
        }
        if !self.caps.blit_subtexel {
            return Some(false);
        }
        let Some((source_rect, uv, mirror_x, mirror_y)) = texture_subtexel_rect(&view, op, logical)
        else {
            return Some(false);
        };
        let Some(texture) = self.blit_texture(handle, &view, modulate, false, mirror_y)? else {
            return Some(false);
        };
        self.submit(Cmd::Blit {
            texture,
            src_rect: source_rect,
            subtexel: Some(uv),
            dst: destination_clip,
            clip: destination_clip,
            mirror: Mirror {
                x: mirror_x,
                y: mirror_y,
            },
            modulate,
            filter: filter(&view),
        })?;
        self.stats.gpu_copies += 1;
        Some(true)
    }

    /// Resolve a registered texture id for blitting `handle`.
    /// `Some(None)` keeps the operation on the CPU; `None` reports a hard error.
    fn blit_texture(
        &mut self,
        handle: i32,
        view: &TexView<'_>,
        modulate: u32,
        quad: bool,
        mirror_y: bool,
    ) -> Option<Option<u32>> {
        let supported = if quad {
            self.caps.blit_quad
        } else {
            self.caps.blit && (!mirror_y || self.caps.blit_mirror_y)
        };
        if !supported || (modulate & 0x00ff_ffff != 0x00ff_ffff && !self.caps.blit_modulate) {
            return Some(None);
        }
        let resolved = self
            .textures
            .resolve(self.executor, self.res, handle, view, self.submission)
            .ok()?;
        Some(resolved.map(|resolved| {
            self.borrowed_used |= resolved.borrowed;
            resolved.id
        }))
    }

    fn tri_pair(
        &mut self,
        quad: [Point; 4],
        color: u32,
        bounds: Clip,
        axis_aligned: bool,
    ) -> Option<bool> {
        let destination_clip = self.local(bounds);
        if destination_clip.area() < self.caps.thresholds.min_fill {
            return Some(false);
        }
        let (r, g, b, a) = channels(color);
        if a == 0 {
            return Some(true);
        }
        if axis_aligned {
            let supported = if a == 255 {
                self.caps.fill_opaque
            } else {
                self.caps.fill_alpha
            };
            if !supported {
                return Some(false);
            }
            self.fill(bounds, [r as u8, g as u8, b as u8], a as u8)?;
            return Some(true);
        }
        let physical_quad = self.physical_quad(quad);
        if self.caps.fill_quad && self.addressable(destination_clip) {
            self.submit(Cmd::FillQuad {
                quad: physical_quad,
                clip: destination_clip,
                color,
            })?;
            self.stats.gpu_fills += 1;
            return Some(true);
        }
        if !self.caps.a8_blend || destination_clip.area() < self.caps.thresholds.min_blend {
            return Some(false);
        }
        let edges = QuadEdges::new(physical_quad);
        self.blend_a8(
            bounds,
            [r as u8, g as u8, b as u8],
            |plane, stride, window, _band| edges.fill(plane, stride, window, a as u8),
        )?;
        Some(true)
    }

    fn tex_mesh(
        &mut self,
        handle: i32,
        modulate: u32,
        source_rect: Rect,
        quad: [Point; 4],
        bounds: Clip,
    ) -> Option<bool> {
        let destination_clip = self.local(bounds);
        if destination_clip.area() < self.caps.thresholds.min_blit
            || !self.addressable(destination_clip)
        {
            return Some(false);
        }
        let (_, _, _, alpha) = channels(modulate);
        if alpha == 0 {
            return Some(true);
        }
        let res = self.res;
        let Some(view) = res.texture(handle) else {
            return Some(false);
        };
        let physical_quad = self.physical_quad(quad);
        if let Some(destination) = axis_aligned_texture_rect(physical_quad) {
            if let Some(texture) = self.blit_texture(handle, &view, modulate, false, false)? {
                self.submit(Cmd::Blit {
                    texture,
                    src_rect: source_rect,
                    subtexel: None,
                    dst: destination,
                    clip: destination_clip,
                    mirror: Mirror::default(),
                    modulate,
                    filter: filter(&view),
                })?;
                self.stats.gpu_copies += 1;
                return Some(true);
            }
        }
        let Some(texture) = self.blit_texture(handle, &view, modulate, true, false)? else {
            return Some(false);
        };
        self.submit(Cmd::BlitQuad {
            texture,
            src_rect: source_rect,
            quad: physical_quad,
            clip: destination_clip,
            modulate,
            filter: filter(&view),
        })?;
        self.stats.gpu_copies += 1;
        Some(true)
    }

    fn physical_quad(&self, quad: [Point; 4]) -> [Point; 4] {
        let scale = self.scale as i32;
        quad.map(|point| Point {
            x: (point.x - self.surface.x0) * scale,
            y: (point.y - self.surface.y0) * scale,
        })
    }
}

/// Visit logical sub-rectangles of `bounds` whose physical area at `scale`
/// fits `capacity` pixels (`None` capacity = unlimited).
fn for_each_band(
    bounds: Clip,
    scale: u32,
    capacity: Option<u32>,
    extent_limit: u32,
    mut visit: impl FnMut(Clip) -> Option<()>,
) -> Option<()> {
    if bounds.is_empty() {
        return Some(());
    }
    let width = (bounds.x1 - bounds.x0) as u32;
    let height = (bounds.y1 - bounds.y0) as u32;
    let axis_max = (extent_limit / scale).max(1);
    let capacity = match capacity {
        Some(capacity) => capacity,
        None if width <= axis_max && height <= axis_max => return visit(bounds),
        None => u32::MAX,
    };
    let pixel = scale * scale;
    if pixel == 0 || capacity < pixel {
        return None;
    }
    let (cols, rows) = if width * pixel <= capacity {
        (width, (capacity / (width * pixel)).clamp(1, height))
    } else {
        ((capacity / pixel).clamp(1, width), 1)
    };
    let cols = cols.min(axis_max);
    let rows = rows.min(axis_max);
    let mut y = bounds.y0;
    while y < bounds.y1 {
        let y1 = (y + rows as i32).min(bounds.y1);
        let mut x = bounds.x0;
        while x < bounds.x1 {
            let x1 = (x + cols as i32).min(bounds.x1);
            visit(Clip::new(x, y, x1, y1))?;
            x = x1;
        }
        y = y1;
    }
    Some(())
}

/// Visit logical sub-rectangles of `bounds` whose aligned A8 mask byte size
/// `align_up(cols * scale, row_align) * (rows * scale)` fits `capacity`.
fn for_each_mask_band(
    bounds: Clip,
    scale: u32,
    capacity: u32,
    row_align: u32,
    extent_limit: u32,
    mut visit: impl FnMut(Clip) -> Option<()>,
) -> Option<()> {
    if bounds.is_empty() {
        return Some(());
    }
    let width = (bounds.x1 - bounds.x0) as u32;
    let height = (bounds.y1 - bounds.y0) as u32;
    let axis_max = (extent_limit / scale).max(1);
    let align = row_align.max(1);
    let min_stride = align_up(scale, align);
    let min_bytes = min_stride.checked_mul(scale)?;
    if min_bytes == 0 || capacity < min_bytes {
        return None;
    }
    let full_cols = width.min(axis_max);
    let full_stride = align_up(full_cols.saturating_mul(scale), align);
    let row_bytes = full_stride.saturating_mul(scale);
    let (cols, rows) = if row_bytes <= capacity {
        (full_cols, (capacity / row_bytes).clamp(1, height))
    } else {
        // Fit as many logical columns as one logical row of height `scale` allows.
        let max_stride = (capacity / scale) / align * align;
        let cols = (max_stride / scale).clamp(1, full_cols);
        (cols, 1)
    };
    let rows = rows.min(axis_max);
    let mut y = bounds.y0;
    while y < bounds.y1 {
        let y1 = (y + rows as i32).min(bounds.y1);
        let mut x = bounds.x0;
        while x < bounds.x1 {
            let x1 = (x + cols as i32).min(bounds.x1);
            visit(Clip::new(x, y, x1, y1))?;
            x = x1;
        }
        y = y1;
    }
    Some(())
}

fn filter(view: &TexView<'_>) -> Filter {
    if view.linear {
        Filter::Linear
    } else {
        Filter::Nearest
    }
}
