//! Turn one frame's plan into GE2D executor commands for one damage region.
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
use crate::geom::{align_up, channels, pack_wh, pack_xy, physical_rect, Clip, Point, Rect};
use crate::mask::{alpha_quad_into_mask, composite_glyph_run, fill_mask_window, QuadEdges};
use crate::plan::{PlanItem, TEX_TRI_WORDS};
use crate::quad::{axis_aligned_texture_rect, texture_source_rect, texture_subtexel_rect};
use crate::renderer::RenderStats;
use crate::textures::Textures;

pub(crate) const MASK_PLANES: u8 = 2;
pub(crate) const CPU_TILES: u8 = 2;

pub(crate) struct Context<'r, E: Executor> {
    pub executor: &'r mut E,
    pub textures: &'r mut Textures,
    pub res: &'r dyn RenderResources,
    pub caps: Capabilities,
    pub scale: u32,
    pub surface: Clip,
    pub submission: u64,
    pub stats: &'r mut RenderStats,
    pub fallback: &'r mut Vec<u32>,
    pub mask_index: &'r mut u8,
    pub cpu_bounds: Clip,
    pub mask_pending: [bool; MASK_PLANES as usize],
    pub mask_cursor: [u32; MASK_PLANES as usize],
    pub tile_index: u8,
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

    fn alloc_mask(&mut self, required: u32, align: u32) -> Option<(MaskId, u32)> {
        let capacity = self.caps.mask_bytes;
        if required > capacity {
            return None;
        }
        let cur = *self.mask_index as usize;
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
                PlanItem::TexTriPair {
                    at,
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
                    if !self.tex_tri_pair(handle, modulate, source_rect, quad, bounds)? {
                        let clip = clip.intersect(bounds);
                        self.push_cpu(words, at, TEX_TRI_WORDS, clip);
                        self.push_cpu(words, at + TEX_TRI_WORDS, TEX_TRI_WORDS, clip);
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

    fn blend_a8(
        &mut self,
        bounds: Clip,
        color: [u8; 3],
        compose: impl Fn(&mut [u8], u32, Rect, Clip),
    ) -> Option<()> {
        if self.local(bounds).is_empty() {
            return Some(());
        }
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

    fn scale_allowed(&self, src: Rect, dst: Rect) -> bool {
        if src.w == dst.w && src.h == dst.h {
            return true;
        }
        let min = self.caps.min_scale_extent.max(1);
        src.w >= min
            && src.h >= min
            && dst.w >= min
            && dst.h >= min
            && src.w.saturating_mul(16) >= dst.w
            && dst.w.saturating_mul(16) >= src.w
            && src.h.saturating_mul(16) >= dst.h
            && dst.h.saturating_mul(16) >= src.h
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
        if let Some((source_rect, mirror_x, mirror_y)) = texture_source_rect(&view, op, logical) {
            if self.scale_allowed(source_rect, destination_clip) {
                let Some(texture) = self.blit_texture(handle, &view, modulate, mirror_y)? else {
                    return Some(false);
                };
                self.submit(Cmd::Blit {
                    texture,
                    src_rect: source_rect,
                    subtexel: None,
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
                return Some(true);
            }
        }
        if !self.caps.blit_subtexel {
            return Some(false);
        }
        let Some((source_rect, uv, mirror_x, mirror_y)) = texture_subtexel_rect(&view, op, logical)
        else {
            return Some(false);
        };
        let min = self.caps.min_scale_extent.max(1);
        let [u0, v0, u1, v1] = uv.coords();
        let span_u = (u1 - u0).abs();
        let span_v = (v1 - v0).abs();
        let dst_w = destination_clip.w as f32;
        let dst_h = destination_clip.h as f32;
        if source_rect.w < min
            || source_rect.h < min
            || destination_clip.w < min
            || destination_clip.h < min
            || mirror_x
            || mirror_y
            || span_u * 15.99 < dst_w
            || dst_w * 15.99 < span_u
            || span_v * 15.99 < dst_h
            || dst_h * 15.99 < span_v
        {
            return Some(false);
        }
        let Some(texture) = self.blit_texture(handle, &view, modulate, mirror_y)? else {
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

    fn blit_texture(
        &mut self,
        handle: i32,
        view: &TexView<'_>,
        modulate: u32,
        mirror_y: bool,
    ) -> Option<Option<u32>> {
        if !self.caps.blit
            || (mirror_y && !self.caps.blit_mirror_y)
            || (modulate & 0x00ff_ffff != 0x00ff_ffff)
        {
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
        if !self.caps.a8_blend || destination_clip.area() < self.caps.thresholds.min_blend {
            return Some(false);
        }
        let physical_quad = self.physical_quad(quad);
        let edges = QuadEdges::new(physical_quad);
        self.blend_a8(
            bounds,
            [r as u8, g as u8, b as u8],
            |plane, stride, window, _band| edges.fill(plane, stride, window, a as u8),
        )?;
        Some(true)
    }

    fn tex_tri_pair(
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
        let Some(destination) = axis_aligned_texture_rect(physical_quad) else {
            return Some(false);
        };
        if !self.addressable(destination) {
            return Some(false);
        }
        let src = if destination == destination_clip {
            source_rect
        } else if source_rect.w == destination.w && source_rect.h == destination.h {
            Rect {
                x: source_rect.x + (destination_clip.x - destination.x),
                y: source_rect.y + (destination_clip.y - destination.y),
                w: destination_clip.w,
                h: destination_clip.h,
            }
        } else {
            return Some(false);
        };
        if !self.scale_allowed(src, destination_clip) {
            return Some(false);
        }
        let Some(texture) = self.blit_texture(handle, &view, modulate, false)? else {
            return Some(false);
        };
        self.submit(Cmd::Blit {
            texture,
            src_rect: src,
            subtexel: None,
            dst: destination_clip,
            clip: destination_clip,
            mirror: Mirror::default(),
            modulate,
            filter: filter(&view),
        })?;
        self.stats.gpu_copies += 1;
        Some(true)
    }

    fn physical_quad(&self, quad: [Point; 4]) -> [Point; 4] {
        let scale = self.scale as i32;
        quad.map(|p| Point {
            x: (p.x - self.surface.x0) * scale,
            y: (p.y - self.surface.y0) * scale,
        })
    }
}

fn filter(view: &TexView<'_>) -> Filter {
    if view.linear {
        Filter::Linear
    } else {
        Filter::Nearest
    }
}

fn for_each_band(
    bounds: Clip,
    scale: u32,
    capacity: Option<u32>,
    limit: u32,
    visit: &mut impl FnMut(Clip) -> Option<()>,
) -> Option<()> {
    let max_logical = (limit / scale).max(1) as i32;
    let mut x = bounds.x0;
    while x < bounds.x1 {
        let mut strip_w = (bounds.x1 - x).min(max_logical);
        if let Some(pixels) = capacity {
            let max_w = (pixels / (scale * scale)).max(1) as i32;
            strip_w = strip_w.min(max_w);
        }
        let physical_w = strip_w as u32 * scale;
        let max_h = capacity
            .map(|pixels| (pixels / physical_w / scale).max(1) as i32)
            .unwrap_or(i32::MAX)
            .min(max_logical);
        let mut y = bounds.y0;
        while y < bounds.y1 {
            let band_h = (bounds.y1 - y).min(max_h);
            visit(Clip::new(x, y, x + strip_w, y + band_h))?;
            y += band_h;
        }
        x += strip_w;
    }
    Some(())
}

fn for_each_mask_band(
    bounds: Clip,
    scale: u32,
    capacity: u32,
    row_align: u32,
    limit: u32,
    visit: &mut impl FnMut(Clip) -> Option<()>,
) -> Option<()> {
    let max_logical = (limit / scale).max(1) as i32;
    let row_align = row_align.max(1);
    let max_row_bytes = capacity / scale;
    let max_strip_w = (max_row_bytes / scale).max(1) as i32;
    let mut x = bounds.x0;
    while x < bounds.x1 {
        let mut strip_w = (bounds.x1 - x).min(max_logical).min(max_strip_w);
        while strip_w > 1 && align_up(strip_w as u32 * scale, row_align) * scale > capacity {
            strip_w -= 1;
        }
        let stride = align_up(strip_w as u32 * scale, row_align);
        let max_rows = (capacity / stride / scale).max(1) as i32;
        let max_h = max_rows.min(max_logical);
        let mut y = bounds.y0;
        while y < bounds.y1 {
            let band_h = (bounds.y1 - y).min(max_h);
            visit(Clip::new(x, y, x + strip_w, y + band_h))?;
            y += band_h;
        }
        x += strip_w;
    }
    Some(())
}
