//! Driver entrypoints for bounded, strided CPU surfaces.

use alloc::vec::Vec;
use pocket_drivers::{
    DamageRect, FontView, FrameInput, PixelFormat, Rect, RenderError, RenderResources, Renderer,
    RendererDescriptor, Surface, Synchronization, Target, TargetOwnership, TexView,
};
use pocket_render::{word_len, Operation};
use pocket_spec::{draw_op, psm};

use super::scene::{
    band_range_mask, run_region, run_strip, RowOcclusion, SceneIndex, StripDraw, STACK_DRAWS,
    STRIP_ROWS,
};
use super::{
    aligned_words, aligned_words_mut, bgr565_to_rgb565, blend_coverage_rgba_span,
    blend_coverage_rgb565_bytes, blend_coverage_rgb565_words, blend_rgb565_fill_words_le,
    blend_rgb565_lut_bytes, blend_rgb565_lut_words, blend_rgb565_pixel, blend_rgb565_span_words_le,
    blend_rgba_fill_span, blend_rgba_span_colors, blit_psm5650_to_rgba_span,
    blit_psm8888_to_rgb565_bytes, blit_psm8888_to_rgb565_words, blit_psm8888_to_rgba_span,
    channels, fill_opaque_rgb565_bytes, fill_opaque_span, pack_rgb565, render_record,
    render_rect_batch, Clip, RenderTarget, Rgb565BlendLut, Rgb565Target, RgbaTarget,
    MAX_RENDER_SCALE, RGB565_LUT_MIN_PIXELS,
};
#[cfg(test)]
use super::{clear_black_rect, render_scaled_clipped};

const FORMATS: &[PixelFormat] = &[
    PixelFormat::Rgba8888,
    PixelFormat::Argb8888,
    PixelFormat::Rgb565,
];

/// Synchronous software renderer with an explicit physical-pixels-per-logical
/// pixel scale. It compiles a compact 32-row Y-banded spatial index once per
/// unique DrawList and reuses it across all strips and damage regions of the
/// frame, culling operations and background clears occluded by opaque geometry.
pub struct RasterRenderer {
    scale: u32,
    scene: SceneIndex,
}

impl RasterRenderer {
    pub fn new(scale: u32) -> Result<Self, RenderError> {
        if !(1..=MAX_RENDER_SCALE).contains(&scale) {
            return Err(RenderError::Unsupported);
        }
        Ok(Self {
            scale,
            scene: SceneIndex::new(),
        })
    }

    pub fn scale(&self) -> u32 {
        self.scale
    }

    /// Release all cached spatial-index heap capacity when idle.
    pub fn shrink_to_fit(&mut self) {
        self.scene.shrink_to_fit();
    }

    /// Heap bytes currently retained by the cached spatial index.
    pub fn index_heap_bytes(&self) -> usize {
        self.scene.heap_bytes()
    }

    /// Validate `words`, prepare the shared 32-row spatial index once across all
    /// dirty Y-bands, and partition the frame's dirty rectangles into disjoint
    /// horizontal strip jobs `[y0, y1)` of at most `band_rows` physical rows
    /// (`0` selects `16`; non-zero values must divide `32`).
    ///
    /// After this returns `Ok(job_count)`, worker threads may execute
    /// [`ParallelBandPlan::render_band`] concurrently in any order using shared
    /// `&self` and `&plan` references.
    pub fn prepare_parallel_bands(
        &mut self,
        plan: &mut ParallelBandPlan,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        surface: &Surface<'_>,
        damage: &[Rect],
        band_rows: u32,
    ) -> Result<usize, RenderError> {
        plan.clear_active();
        let step = if band_rows == 0 { 16 } else { band_rows };
        if step > STRIP_ROWS as u32 || !(STRIP_ROWS as u32).is_multiple_of(step) {
            return Err(RenderError::Unsupported);
        }

        let geometry = Geometry::new(resources, surface, self.scale)?;
        let format = surface.format();
        let stride = surface.stride_bytes();
        let indexed = SceneIndex::can_index(geometry.width, geometry.height, words.len());

        let mut stack_dirty = [geometry.region; 8];
        let (dirty_roots, band_mask): (&[Clip], u64) = if damage.is_empty() {
            let root = geometry.region;
            if root.x0 < root.x1 && root.y0 < root.y1 {
                let mask =
                    band_range_mask((root.y0 >> 5) as usize, ((root.y1 - 1) >> 5) as usize);
                stack_dirty[0] = root;
                (&stack_dirty[..1], mask)
            } else {
                (&stack_dirty[..0], 0)
            }
        } else if damage.len() <= stack_dirty.len() {
            let mut count = 0usize;
            let mut mask = 0u64;
            for &rect in damage {
                let root = physical(rect).intersect(geometry.region);
                if root.x0 < root.x1 && root.y0 < root.y1 {
                    mask |=
                        band_range_mask((root.y0 >> 5) as usize, ((root.y1 - 1) >> 5) as usize);
                    stack_dirty[count] = root;
                    count += 1;
                }
            }
            (&stack_dirty[..count], mask)
        } else {
            plan.dirty_scratch.clear();
            plan.dirty_scratch.reserve(damage.len());
            let mut mask = 0u64;
            for &rect in damage {
                let root = physical(rect).intersect(geometry.region);
                if root.x0 < root.x1 && root.y0 < root.y1 {
                    mask |=
                        band_range_mask((root.y0 >> 5) as usize, ((root.y1 - 1) >> 5) as usize);
                    plan.dirty_scratch.push(root);
                }
            }
            (&plan.dirty_scratch, mask)
        };

        if indexed {
            self.scene.prepare_strict_bands(
                resources,
                words,
                geometry.viewport,
                self.scale,
                band_mask,
            )?;
        } else {
            pocket_render::validate(words, geometry.viewport)
                .map_err(|_| RenderError::InvalidFrame)?;
        }

        plan.indexed = indexed;
        plan.geometry = geometry;
        plan.format = format;
        plan.stride = stride;
        plan.scale = self.scale;

        if dirty_roots.is_empty() {
            return Ok(0);
        }

        let step_i = step as i32;
        let mut y = geometry.region.y0;
        while y < geometry.region.y1 {
            let y1 = (((y / step_i) + 1) * step_i).min(geometry.region.y1);
            let roots_start = plan.roots.len();
            for &root in dirty_roots {
                let ry0 = root.y0.max(y);
                let ry1 = root.y1.min(y1);
                if ry0 < ry1 {
                    plan.roots.push(Clip {
                        x0: root.x0,
                        y0: ry0,
                        x1: root.x1,
                        y1: ry1,
                    });
                }
            }
            if plan.roots.len() > roots_start {
                plan.jobs.push(BandJob {
                    y0: y,
                    y1,
                    roots_start: roots_start as u32,
                    roots_end: plan.roots.len() as u32,
                });
            }
            y = y1;
        }

        Ok(plan.jobs.len())
    }

    /// Stream the full physical frame through a small reusable `strip_buffer`
    /// of at most `strip_rows` rows (`strip_buffer.len() >= width * rows * bpp`),
    /// compiling the DrawList index once and invoking `on_strip` per strip with
    /// zero per-strip heap allocations.
    pub fn render_micro_strips(
        &mut self,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        format: PixelFormat,
        strip_rows: u32,
        strip_buffer: &mut [u8],
        mut on_strip: impl FnMut(Rect, &[u8]) -> Result<(), RenderError>,
    ) -> Result<(), RenderError> {
        if strip_rows == 0 || !FORMATS.contains(&format) {
            return Err(RenderError::Unsupported);
        }
        let (viewport_w, viewport_h) = resources.viewport();
        if !viewport_w.is_finite()
            || !viewport_h.is_finite()
            || viewport_w < 1.0
            || viewport_h < 1.0
            || viewport_w >= i32::MAX as f32
            || viewport_h >= i32::MAX as f32
        {
            return Err(RenderError::InvalidFrame);
        }
        let viewport = DamageRect::new(0, 0, viewport_w as i32, viewport_h as i32);
        let width = viewport
            .x1
            .checked_mul(self.scale as i32)
            .ok_or(RenderError::InvalidFrame)?;
        let height = viewport
            .y1
            .checked_mul(self.scale as i32)
            .ok_or(RenderError::InvalidFrame)?;
        width.checked_mul(height).ok_or(RenderError::InvalidFrame)?;

        let bpp = format.bits_per_pixel() / 8;
        let stride = (width as usize)
            .checked_mul(bpp)
            .ok_or(RenderError::InvalidFrame)?;
        let max_rows = (strip_rows as i32).min(height) as usize;
        let needed = stride
            .checked_mul(max_rows)
            .ok_or(RenderError::InvalidFrame)?;
        if strip_buffer.len() < needed {
            return Err(RenderError::InvalidFrame);
        }

        let indexed = SceneIndex::can_index(width, height, words.len());
        if indexed {
            self.scene
                .prepare_strict(resources, words, viewport, self.scale)?;
            return render_banded_micro_strips(
                &self.scene,
                resources,
                words,
                width,
                height,
                self.scale,
                format,
                stride,
                strip_rows,
                strip_buffer,
                &mut on_strip,
            );
        }

        let mut y = 0u32;
        let total_h = height as u32;
        let width_u = width as u32;
        while y < total_h {
            let rows = strip_rows.min(total_h - y);
            let byte_len = stride * rows as usize;
            let region = Rect::new(0, y, width_u, rows);
            {
                let mut surface =
                    Surface::new(&mut strip_buffer[..byte_len], region, stride, format)
                        .map_err(|_| RenderError::InvalidFrame)?;
                render_surface_fallback(resources, words, &mut surface, self.scale)?;
            }
            on_strip(region, &strip_buffer[..byte_len])?;
            y += rows;
        }
        Ok(())
    }

    /// Render only the strips intersecting physical `damage_regions` (such as
    /// [`pocket_render::damage::DamagePlan::regions`]) through a reusable
    /// `strip_buffer` of at most `strip_rows` rows.
    ///
    /// Validates, hashes, and indexes `words` **once** for the entire frame
    /// across only the 32-row Y-bands touched by `damage_regions`, then invokes
    /// `on_strip(strip_region, strip_damage, strip_bytes)` for each dirty strip
    /// in ascending Y order with zero heap allocations on partial updates.
    #[allow(clippy::too_many_arguments)]
    pub fn render_damaged_strips(
        &mut self,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        format: PixelFormat,
        strip_rows: u32,
        strip_buffer: &mut [u8],
        damage_regions: &[DamageRect],
        mut on_strip: impl FnMut(Rect, &[Rect], &[u8]) -> Result<(), RenderError>,
    ) -> Result<(), RenderError> {
        if strip_rows == 0 || !FORMATS.contains(&format) {
            return Err(RenderError::Unsupported);
        }
        let (viewport_w, viewport_h) = resources.viewport();
        if !viewport_w.is_finite()
            || !viewport_h.is_finite()
            || viewport_w < 1.0
            || viewport_h < 1.0
            || viewport_w >= i32::MAX as f32
            || viewport_h >= i32::MAX as f32
        {
            return Err(RenderError::InvalidFrame);
        }
        let viewport = DamageRect::new(0, 0, viewport_w as i32, viewport_h as i32);
        let width = viewport
            .x1
            .checked_mul(self.scale as i32)
            .ok_or(RenderError::InvalidFrame)?;
        let height = viewport
            .y1
            .checked_mul(self.scale as i32)
            .ok_or(RenderError::InvalidFrame)?;
        width.checked_mul(height).ok_or(RenderError::InvalidFrame)?;

        let bpp = format.bits_per_pixel() / 8;
        let stride = (width as usize)
            .checked_mul(bpp)
            .ok_or(RenderError::InvalidFrame)?;
        let max_rows = (strip_rows as i32).min(height) as usize;
        let needed = stride
            .checked_mul(max_rows)
            .ok_or(RenderError::InvalidFrame)?;
        if strip_buffer.len() < needed {
            return Err(RenderError::InvalidFrame);
        }

        let phys_screen = DamageRect::new(0, 0, width, height);
        let mut band_mask = 0u64;
        for r in damage_regions {
            let hit = r.intersect(phys_screen);
            if !hit.is_empty() {
                band_mask |= band_range_mask((hit.y0 >> 5) as usize, ((hit.y1 - 1) >> 5) as usize);
            }
        }

        let indexed = SceneIndex::can_index(width, height, words.len());
        if indexed {
            self.scene
                .prepare_strict_bands(resources, words, viewport, self.scale, band_mask)?;
            if band_mask == 0 {
                return Ok(());
            }
        } else {
            pocket_render::validate(words, viewport).map_err(|_| RenderError::InvalidFrame)?;
            if band_mask == 0 {
                return Ok(());
            }
        }

        let total_h = height as u32;
        let width_u = width as u32;
        let mut y = 0u32;
        let mut overflow_clips: Vec<Clip> = Vec::new();
        let mut overflow_rects: Vec<Rect> = Vec::new();
        while y < total_h {
            let rows = strip_rows.min(total_h - y);
            let sb0 = (y >> 5) as usize;
            let sb1 = ((y + rows - 1) >> 5) as usize;
            if (band_range_mask(sb0, sb1) & band_mask) == 0 {
                y += rows;
                continue;
            }
            let strip_dmg = DamageRect::new(0, y as i32, width, (y + rows) as i32);
            let strip_region = Rect::new(0, y, width_u, rows);
            let byte_len = stride * rows as usize;

            if damage_regions.len() <= 8 {
                let mut stack_clips = [Clip {
                    x0: 0,
                    y0: 0,
                    x1: 0,
                    y1: 0,
                }; 8];
                let mut stack_rects = [Rect::new(0, 0, 0, 0); 8];
                let mut n_dmg = 0usize;
                for r in damage_regions {
                    let hit = r.intersect(strip_dmg);
                    if !hit.is_empty() {
                        stack_clips[n_dmg] = Clip {
                            x0: hit.x0,
                            y0: hit.y0,
                            x1: hit.x1,
                            y1: hit.y1,
                        };
                        stack_rects[n_dmg] = Rect::new(
                            hit.x0 as u32,
                            hit.y0 as u32,
                            (hit.x1 - hit.x0) as u32,
                            (hit.y1 - hit.y0) as u32,
                        );
                        n_dmg += 1;
                    }
                }
                if n_dmg > 0 {
                    {
                        let mut surface =
                            Surface::new(&mut strip_buffer[..byte_len], strip_region, stride, format)
                                .map_err(|_| RenderError::InvalidFrame)?;
                        if indexed {
                            let geometry = Geometry {
                                viewport,
                                width,
                                height,
                                region: Clip {
                                    x0: 0,
                                    y0: y as i32,
                                    x1: width,
                                    y1: (y + rows) as i32,
                                },
                            };
                            let mut target = SurfaceTarget::new(&mut surface, geometry);
                            render_indexed_roots(
                                resources,
                                words,
                                &self.scene,
                                &mut target,
                                geometry,
                                &stack_clips[..n_dmg],
                                self.scale,
                            )?;
                        } else {
                            render_surface_regions_fallback(
                                resources,
                                words,
                                &mut surface,
                                self.scale,
                                &stack_rects[..n_dmg],
                            )?;
                        }
                    }
                    on_strip(strip_region, &stack_rects[..n_dmg], &strip_buffer[..byte_len])?;
                }
            } else {
                overflow_clips.clear();
                overflow_rects.clear();
                for r in damage_regions {
                    let hit = r.intersect(strip_dmg);
                    if !hit.is_empty() {
                        overflow_clips.push(Clip {
                            x0: hit.x0,
                            y0: hit.y0,
                            x1: hit.x1,
                            y1: hit.y1,
                        });
                        overflow_rects.push(Rect::new(
                            hit.x0 as u32,
                            hit.y0 as u32,
                            (hit.x1 - hit.x0) as u32,
                            (hit.y1 - hit.y0) as u32,
                        ));
                    }
                }
                if !overflow_rects.is_empty() {
                    {
                        let mut surface =
                            Surface::new(&mut strip_buffer[..byte_len], strip_region, stride, format)
                                .map_err(|_| RenderError::InvalidFrame)?;
                        if indexed {
                            let geometry = Geometry {
                                viewport,
                                width,
                                height,
                                region: Clip {
                                    x0: 0,
                                    y0: y as i32,
                                    x1: width,
                                    y1: (y + rows) as i32,
                                },
                            };
                            let mut target = SurfaceTarget::new(&mut surface, geometry);
                            render_indexed_roots(
                                resources,
                                words,
                                &self.scene,
                                &mut target,
                                geometry,
                                &overflow_clips,
                                self.scale,
                            )?;
                        } else {
                            render_surface_regions_fallback(
                                resources,
                                words,
                                &mut surface,
                                self.scale,
                                &overflow_rects,
                            )?;
                        }
                    }
                    on_strip(strip_region, &overflow_rects, &strip_buffer[..byte_len])?;
                }
            }
            y += rows;
        }
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
fn render_banded_micro_strips<'a, R: RenderResources + ?Sized>(
    scene: &SceneIndex,
    resources: &'a R,
    words: &[u32],
    width: i32,
    height: i32,
    scale: u32,
    format: PixelFormat,
    stride: usize,
    strip_rows: u32,
    strip_buffer: &mut [u8],
    on_strip: &mut impl FnMut(Rect, &[u8]) -> Result<(), RenderError>,
) -> Result<(), RenderError> {
    use core::mem::MaybeUninit;

    let width_u = width as u32;
    let total_h = height as u32;
    let total_len = width as usize * height as usize;
    let scale_i = scale as i32;

    if strip_rows > STRIP_ROWS as u32 || (STRIP_ROWS as u32) % strip_rows != 0 {
        let mut y = 0u32;
        while y < total_h {
            let rows = strip_rows.min(total_h - y);
            let byte_len = stride * rows as usize;
            let region = Rect::new(0, y, width_u, rows);
            {
                let mut surface =
                    Surface::new(&mut strip_buffer[..byte_len], region, stride, format)
                        .map_err(|_| RenderError::InvalidFrame)?;
                let geometry = Geometry::new(resources, &surface, scale)?;
                let mut target = SurfaceTarget::new(&mut surface, geometry);
                render_indexed_roots(
                    resources,
                    words,
                    scene,
                    &mut target,
                    geometry,
                    &[geometry.region],
                    scale,
                )?;
            }
            on_strip(region, &strip_buffer[..byte_len])?;
            y += rows;
        }
        return Ok(());
    }

    const RES_SLOTS: usize = 16;
    let mut band_y0 = 0i32;
    while band_y0 < height {
        let band_y1 = (band_y0 + STRIP_ROWS).min(height);
        let band = (band_y0 / STRIP_ROWS) as usize;
        let band_clip = Clip {
            x0: 0,
            y0: band_y0,
            x1: width,
            y1: band_y1,
        };
        let mut occ = RowOcclusion::new(band_clip);
        let mut stack_buf: [MaybeUninit<StripDraw>; STACK_DRAWS] =
            [const { MaybeUninit::uninit() }; STACK_DRAWS];
        let mut stack_len = 0usize;
        let mut overflow: Vec<StripDraw> = Vec::new();

        for &op_idx in scene.band_slice(band).iter().rev() {
            if occ.is_fully_occluded() {
                break;
            }
            let op = scene.op(op_idx as usize);
            if let Some(draw) = occ.test_and_occlude(op_idx, op, band_clip) {
                if stack_len < STACK_DRAWS {
                    stack_buf[stack_len].write(draw);
                    stack_len += 1;
                } else {
                    overflow.push(draw);
                }
            }
        }

        // Pre-validate up to RES_SLOTS resource-bearing ops once for the entire
        // 32-row Y-band instead of repeating lookup/validation on every micro-strip.
        let mut res_cache: [Option<OperationResources<'a, R>>; RES_SLOTS] =
            [const { None }; RES_SLOTS];
        let mut res_slot_map = [0xffu8; STACK_DRAWS];
        let mut res_used = 0usize;
        for idx in (0..stack_len).rev() {
            if res_used >= RES_SLOTS {
                break;
            }
            let draw = unsafe { stack_buf[idx].assume_init() };
            let indexed = scene.op(draw.op_index as usize);
            let opcode = indexed.opcode();
            if matches!(
                opcode,
                draw_op::TEX_QUAD | draw_op::TEX_TRI | draw_op::GLYPH_RUN
            ) {
                let at = indexed.start();
                let len = word_len(words, at).map_err(|_| RenderError::InvalidFrame)?;
                let op = Operation {
                    opcode,
                    words: &words[at..at + len],
                    clip: DamageRect::new(0, 0, 1, 1),
                };
                res_cache[res_used] = Some(OperationResources::new(resources, &op, scale)?);
                res_slot_map[idx] = res_used as u8;
                res_used += 1;
            }
        }

        let mut y = band_y0;
        let step = strip_rows as i32;
        while y < band_y1 {
            let y1 = (y + step).min(band_y1);
            let rows = (y1 - y) as u32;
            let row_pixels = (width * (y1 - y)) as usize;
            let byte_len = stride * rows as usize;
            let base = (y * width) as usize;
            let region = Rect::new(0, y as u32, width_u, rows);

            macro_rules! replay_on {
                ($target:expr) => {{
                    let tgt = $target;
                    occ.for_each_uncovered_rows(y, y1, |ry, x0, x1| {
                        tgt.clear_span((ry * width + x0) as usize, (x1 - x0) as usize);
                    });
                    for &draw in overflow.iter().rev() {
                        if let Some(sub) = draw.clipped_rows(y as u16, y1 as u16) {
                            draw_indexed_op_stack(
                                resources, words, scene, sub, tgt, width, scale, scale_i,
                            )?;
                        }
                    }
                    for idx in (0..stack_len).rev() {
                        let draw = unsafe { stack_buf[idx].assume_init() };
                        if let Some(sub) = draw.clipped_rows(y as u16, y1 as u16) {
                            let indexed = scene.op(sub.op_index as usize);
                            let at = indexed.start();
                            let rect_count = indexed.rect_count();
                            let slot = res_slot_map[idx];
                            if slot != 0xff {
                                let op_res = res_cache[slot as usize].as_ref().unwrap();
                                execute_strip_draw(
                                    op_res, words, at, rect_count, sub, tgt, width, scale_i,
                                );
                            } else if matches!(
                                indexed.opcode(),
                                draw_op::TEX_QUAD | draw_op::TEX_TRI | draw_op::GLYPH_RUN
                            ) {
                                draw_indexed_op_stack(
                                    resources, words, scene, sub, tgt, width, scale, scale_i,
                                )?;
                            } else {
                                execute_strip_draw(
                                    resources, words, at, rect_count, sub, tgt, width, scale_i,
                                );
                            }
                        }
                    }
                }};
            }

            match format {
                #[cfg(target_endian = "little")]
                PixelFormat::Rgb565 => {
                    if let Some(words16) = aligned_words_mut::<u16>(&mut strip_buffer[..byte_len]) {
                        let mut fast = OffsetTarget {
                            inner: Rgb565Target { pixels: words16 },
                            base,
                            total_len,
                        };
                        replay_on!(&mut fast);
                    } else {
                        let mut surface =
                            Surface::new(&mut strip_buffer[..byte_len], region, stride, format)
                                .map_err(|_| RenderError::InvalidFrame)?;
                        let geometry = Geometry::new(resources, &surface, scale)?;
                        let mut fallback_tgt = SurfaceTarget::new(&mut surface, geometry);
                        replay_on!(&mut fallback_tgt);
                    }
                }
                PixelFormat::Rgba8888 => {
                    let mut fast = OffsetTarget {
                        inner: RgbaTarget::<false> {
                            bytes: &mut strip_buffer[..row_pixels * 4],
                        },
                        base,
                        total_len,
                    };
                    replay_on!(&mut fast);
                }
                PixelFormat::Argb8888 => {
                    let mut fast = OffsetTarget {
                        inner: RgbaTarget::<true> {
                            bytes: &mut strip_buffer[..row_pixels * 4],
                        },
                        base,
                        total_len,
                    };
                    replay_on!(&mut fast);
                }
                #[cfg(not(target_endian = "little"))]
                PixelFormat::Rgb565 => {
                    let mut surface =
                        Surface::new(&mut strip_buffer[..byte_len], region, stride, format)
                            .map_err(|_| RenderError::InvalidFrame)?;
                    let geometry = Geometry::new(resources, &surface, scale)?;
                    let mut fallback_tgt = SurfaceTarget::new(&mut surface, geometry);
                    replay_on!(&mut fallback_tgt);
                }
                _ => return Err(RenderError::Unsupported),
            }

            on_strip(region, &strip_buffer[..byte_len])?;
            y = y1;
        }

        band_y0 = band_y1;
    }
    Ok(())
}

impl Renderer for RasterRenderer {
    type Submission = ();

    fn descriptor(&self) -> RendererDescriptor {
        RendererDescriptor::new(
            FORMATS,
            TargetOwnership::CpuVisible,
            Synchronization::Immediate,
            pocket_spec::DRAW_LIST_VERSION,
            false,
        )
        .expect("software descriptor has a fixed valid configuration")
    }

    fn render(&mut self, frame: &mut FrameInput<'_>) -> Result<(), RenderError> {
        match &mut frame.target {
            Target::CpuVisible(surface) if frame.damage.is_empty() => render_surface_with_index(
                &mut self.scene,
                frame.resources,
                &frame.list.words,
                surface,
                self.scale,
            ),
            Target::CpuVisible(surface) => render_surface_regions_with_index(
                &mut self.scene,
                frame.resources,
                &frame.list.words,
                surface,
                self.scale,
                frame.damage,
            ),
            _ => Err(RenderError::Unsupported),
        }
    }

    fn wait(&mut self, _: &()) -> Result<(), RenderError> {
        Ok(())
    }
    fn retire(&mut self, _: ()) {}
}

/// Clear the acquired region to opaque black, then render the DrawList.
/// Surface coordinates and stride are physical; DrawList geometry remains
/// logical. Padding and all bytes outside the acquired region are preserved.
/// Native text operations are known records and are skipped.
///
/// A decode error can leave partial pixels in the region; the caller must
/// discard its damage history. All writes have finished when this returns.
pub fn render_surface(
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
) -> Result<(), RenderError> {
    let geometry = Geometry::new(resources, surface, scale)?;
    if !SceneIndex::can_index(geometry.width, geometry.height, words.len()) {
        return render_surface_fallback(resources, words, surface, scale);
    }
    let band_mask = if geometry.region.y0 < geometry.region.y1 {
        band_range_mask(
            (geometry.region.y0 >> 5) as usize,
            ((geometry.region.y1 - 1) >> 5) as usize,
        )
    } else {
        0
    };
    let mut scene = SceneIndex::new();
    scene.prepare_strict_bands(resources, words, geometry.viewport, scale, band_mask)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    render_indexed_roots(
        resources,
        words,
        &scene,
        &mut target,
        geometry,
        &[geometry.region],
        scale,
    )
}

fn render_surface_with_index(
    scene: &mut SceneIndex,
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
) -> Result<(), RenderError> {
    let geometry = Geometry::new(resources, surface, scale)?;
    if !SceneIndex::can_index(geometry.width, geometry.height, words.len()) {
        return render_surface_fallback(resources, words, surface, scale);
    }
    scene.prepare_strict(resources, words, geometry.viewport, scale)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    render_indexed_roots(
        resources,
        words,
        scene,
        &mut target,
        geometry,
        &[geometry.region],
        scale,
    )
}

/// Clear and replay the DrawList inside each physical rectangle of `regions`
/// intersected with the acquired region, in list order. Every rectangle
/// replays the DrawList under that root clip, so painter order holds for
/// translucent operations; occluded operations and covered background clears
/// are skipped via per-scanline front-to-back culling. Pixels outside the
/// rectangles keep their previous values; an empty list writes nothing.
pub fn render_surface_regions(
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
    regions: &[Rect],
) -> Result<(), RenderError> {
    let mut scene = SceneIndex::new();
    render_surface_regions_with_index(&mut scene, resources, words, surface, scale, regions)
}

fn render_surface_regions_with_index(
    scene: &mut SceneIndex,
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
    regions: &[Rect],
) -> Result<(), RenderError> {
    let geometry = Geometry::new(resources, surface, scale)?;
    if !SceneIndex::can_index(geometry.width, geometry.height, words.len()) {
        return render_surface_regions_fallback(resources, words, surface, scale, regions);
    }
    let mut stack_roots = [geometry.region; 8];
    if regions.len() <= stack_roots.len() {
        let mut count = 0usize;
        let mut band_mask = 0u64;
        for &region in regions {
            let root = physical(region).intersect(geometry.region);
            if root.x0 < root.x1 && root.y0 < root.y1 {
                band_mask |=
                    band_range_mask((root.y0 >> 5) as usize, ((root.y1 - 1) >> 5) as usize);
                stack_roots[count] = root;
                count += 1;
            }
        }
        scene.prepare_strict_bands(resources, words, geometry.viewport, scale, band_mask)?;
        if count == 0 {
            return Ok(());
        }
        let mut target = SurfaceTarget::new(surface, geometry);
        render_indexed_roots(
            resources,
            words,
            scene,
            &mut target,
            geometry,
            &stack_roots[..count],
            scale,
        )
    } else {
        let mut roots = Vec::with_capacity(regions.len());
        let mut band_mask = 0u64;
        for &region in regions {
            let root = physical(region).intersect(geometry.region);
            if root.x0 < root.x1 && root.y0 < root.y1 {
                band_mask |=
                    band_range_mask((root.y0 >> 5) as usize, ((root.y1 - 1) >> 5) as usize);
                roots.push(root);
            }
        }
        scene.prepare_strict_bands(resources, words, geometry.viewport, scale, band_mask)?;
        if roots.is_empty() {
            return Ok(());
        }
        let mut target = SurfaceTarget::new(surface, geometry);
        render_indexed_roots(resources, words, scene, &mut target, geometry, &roots, scale)
    }
}

/// Contiguous whole-row strip adapter over aconcrete target `T`, eliminating
/// per-span `match format`, `align_to_mut`, and `local_offset` checks when the
/// acquired `Surface` holds tightly packed whole rows (100% of strip displays
/// and full-frame buffers).
struct OffsetTarget<T> {
    inner: T,
    base: usize,
    total_len: usize,
}

impl<T: RenderTarget> RenderTarget for OffsetTarget<T> {
    #[inline(always)]
    fn pixel_len(&self) -> usize {
        self.total_len
    }
    #[inline(always)]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        self.inner.blend(offset - self.base, r, g, b, a);
    }
    #[inline(always)]
    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        self.inner.fill_opaque(start - self.base, len, r, g, b);
    }
    #[inline(always)]
    fn clear_span(&mut self, start: usize, len: usize) {
        self.inner.clear_span(start - self.base, len);
    }
    #[inline(always)]
    fn fill_rect_translucent(&mut self, stride: i32, c: Clip, r: u32, g: u32, b: u32, a: u32) {
        let row_y0 = self.base as i32 / stride;
        let shifted = Clip {
            x0: c.x0,
            y0: c.y0 - row_y0,
            x1: c.x1,
            y1: c.y1 - row_y0,
        };
        self.inner.fill_rect_translucent(stride, shifted, r, g, b, a);
    }
    #[inline(always)]
    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        self.inner.blend_fill(start - self.base, len, r, g, b, a);
    }
    #[inline(always)]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        self.inner.blend_span(start - self.base, colors);
    }
    #[inline(always)]
    fn blend_coverage(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        self.inner
            .blend_coverage(start - self.base, coverages, r, g, b, a);
    }
    #[inline(always)]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        self.inner.blit_psm5650(start - self.base, src_bytes, count);
    }
    #[inline(always)]
    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        self.inner.blit_psm8888(start - self.base, src_bytes, count);
    }
    #[inline(always)]
    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let row_y0 = self.base as i32 / stride;
        let shifted = Clip {
            x0: c.x0,
            y0: c.y0 - row_y0,
            x1: c.x1,
            y1: c.y1 - row_y0,
        };
        self.inner.copy_first_row(stride, shifted)
    }

    #[inline(always)]
    fn rgb565_rect_ptr(
        &mut self,
        min_x: i32,
        max_x: i32,
        min_y: i32,
        max_y: i32,
        stride: i32,
    ) -> Option<(*mut u16, usize)> {
        if stride <= 0 {
            return None;
        }
        let row_y0 = (self.base / stride as usize) as i32;
        self.inner
            .rgb565_rect_ptr(min_x, max_x, min_y - row_y0, max_y - row_y0, stride)
    }
}

fn render_indexed_roots<'a, R: RenderResources + ?Sized>(
    resources: &'a R,
    words: &[u32],
    scene: &SceneIndex,
    target: &mut SurfaceTarget<'_>,
    geometry: Geometry,
    roots: &[Clip],
    scale: u32,
) -> Result<(), RenderError> {
    if roots.is_empty() {
        return Ok(());
    }
    let total_len = geometry.width as usize * geometry.height as usize;
    if let Some((first, end)) = target.rows {
        let row_pixels = end - first;
        match target.format {
            #[cfg(target_endian = "little")]
            PixelFormat::Rgb565 => {
                let byte_len = row_pixels * 2;
                if let Some(words16) = aligned_words_mut::<u16>(&mut target.pixels[..byte_len]) {
                    let mut fast = OffsetTarget {
                        inner: Rgb565Target { pixels: words16 },
                        base: first,
                        total_len,
                    };
                    return render_indexed_roots_typed(
                        resources, words, scene, &mut fast, geometry, roots, scale,
                    );
                }
            }
            PixelFormat::Rgba8888 => {
                let mut fast = OffsetTarget {
                    inner: RgbaTarget::<false> {
                        bytes: &mut target.pixels[..row_pixels * 4],
                    },
                    base: first,
                    total_len,
                };
                return render_indexed_roots_typed(
                    resources, words, scene, &mut fast, geometry, roots, scale,
                );
            }
            PixelFormat::Argb8888 => {
                let mut fast = OffsetTarget {
                    inner: RgbaTarget::<true> {
                        bytes: &mut target.pixels[..row_pixels * 4],
                    },
                    base: first,
                    total_len,
                };
                return render_indexed_roots_typed(
                    resources, words, scene, &mut fast, geometry, roots, scale,
                );
            }
            _ => {}
        }
    }
    render_indexed_roots_typed(resources, words, scene, target, geometry, roots, scale)
}

fn render_indexed_roots_typed<'a, R: RenderResources + ?Sized, T: RenderTarget>(
    resources: &'a R,
    words: &[u32],
    scene: &SceneIndex,
    target: &mut T,
    geometry: Geometry,
    roots: &[Clip],
    scale: u32,
) -> Result<(), RenderError> {
    let scale_i = scale as i32;
    let stride = geometry.width;

    if roots.len() == 1 {
        let root = roots[0];
        if root.x0 >= root.x1 || root.y0 >= root.y1 {
            return Ok(());
        }
        if (root.y0 / STRIP_ROWS) == ((root.y1 - 1) / STRIP_ROWS) {
            return run_strip(
                scene,
                target,
                stride,
                true,
                root,
                |target, draw| {
                    draw_indexed_op_stack(
                        resources,
                        words,
                        scene,
                        draw,
                        target,
                        stride,
                        scale,
                        scale_i,
                    )
                },
            );
        }
    }

    const STACK_CACHE: usize = 16;
    let mut stack_cache: [Option<(u16, OperationResources<'a, R>)>; STACK_CACHE] =
        [const { None }; STACK_CACHE];
    let mut stack_cache_len = 0usize;
    let mut overflow_cache: Vec<(u16, OperationResources<'a, R>)> = Vec::new();

    for &root in roots {
        run_region(
            scene,
            target,
            stride,
            true,
            root,
            |target, draw| {
                let op_idx = draw.op_index;
                let indexed = scene.op(op_idx as usize);
                let at = indexed.start();
                let rect_count = indexed.rect_count();
                let opcode = indexed.opcode();
                if matches!(
                    opcode,
                    draw_op::TEX_QUAD | draw_op::TEX_TRI | draw_op::GLYPH_RUN
                ) {
                    for slot in &stack_cache[..stack_cache_len] {
                        if let Some((k, op_res)) = slot {
                            if *k == op_idx {
                                execute_strip_draw(
                                    op_res, words, at, rect_count, draw, target, stride, scale_i,
                                );
                                return Ok(());
                            }
                        }
                    }
                    for (k, op_res) in &overflow_cache {
                        if *k == op_idx {
                            execute_strip_draw(
                                op_res, words, at, rect_count, draw, target, stride, scale_i,
                            );
                            return Ok(());
                        }
                    }
                    let len = word_len(words, at).map_err(|_| RenderError::InvalidFrame)?;
                    let slice = &words[at..at + len];
                    let op = Operation {
                        opcode,
                        words: slice,
                        clip: geometry.viewport,
                    };
                    let op_res = OperationResources::new(resources, &op, scale)?;
                    execute_strip_draw(
                        &op_res, words, at, rect_count, draw, target, stride, scale_i,
                    );
                    if stack_cache_len < STACK_CACHE {
                        stack_cache[stack_cache_len] = Some((op_idx, op_res));
                        stack_cache_len += 1;
                    } else {
                        overflow_cache.push((op_idx, op_res));
                    }
                } else {
                    execute_strip_draw(
                        resources, words, at, rect_count, draw, target, stride, scale_i,
                    );
                }
                Ok(())
            },
        )?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_indexed_op_stack<R: RenderResources + ?Sized, T: RenderTarget>(
    resources: &R,
    words: &[u32],
    scene: &SceneIndex,
    draw: StripDraw,
    target: &mut T,
    stride: i32,
    scale: u32,
    scale_i: i32,
) -> Result<(), RenderError> {
    let indexed = scene.op(draw.op_index as usize);
    let at = indexed.start();
    let rect_count = indexed.rect_count();
    let opcode = indexed.opcode();
    if matches!(
        opcode,
        draw_op::TEX_QUAD | draw_op::TEX_TRI | draw_op::GLYPH_RUN
    ) {
        let len = word_len(words, at).map_err(|_| RenderError::InvalidFrame)?;
        let slice = &words[at..at + len];
        let op = Operation {
            opcode,
            words: slice,
            clip: DamageRect::new(0, 0, 1, 1),
        };
        let op_res = OperationResources::new(resources, &op, scale)?;
        execute_strip_draw(&op_res, words, at, rect_count, draw, target, stride, scale_i);
    } else {
        execute_strip_draw(
            resources, words, at, rect_count, draw, target, stride, scale_i,
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn execute_strip_draw<T: RenderTarget>(
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    at: usize,
    rect_count: usize,
    draw: StripDraw,
    target: &mut T,
    stride: i32,
    scale_i: i32,
) {
    if rect_count > 1 {
        if draw.has_hole() {
            let (left, right) = draw.left_right_clips();
            render_rect_batch(words, at, rect_count, target, stride, scale_i, left);
            render_rect_batch(words, at, rect_count, target, stride, scale_i, right);
        } else {
            render_rect_batch(
                words,
                at,
                rect_count,
                target,
                stride,
                scale_i,
                draw.full_clip(),
            );
        }
        return;
    }
    if draw.has_hole() {
        let (left, right) = draw.left_right_clips();
        render_record(resources, words, at, target, stride, scale_i, left);
        render_record(resources, words, at, target, stride, scale_i, right);
    } else {
        render_record(
            resources,
            words,
            at,
            target,
            stride,
            scale_i,
            draw.full_clip(),
        );
    }
}

/// Fallback for synthetic viewports larger than 65535 physical pixels on an axis.
fn render_surface_fallback(
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
) -> Result<(), RenderError> {
    let geometry = Geometry::new(resources, surface, scale)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    for y in geometry.region.y0..geometry.region.y1 {
        target.clear_span(
            (y * geometry.width + geometry.region.x0) as usize,
            (geometry.region.x1 - geometry.region.x0) as usize,
        );
    }
    for operation in pocket_render::DrawOps::new(words, geometry.viewport) {
        let operation = operation.map_err(|_| RenderError::InvalidFrame)?;
        render_one(
            resources,
            &operation,
            &mut target,
            geometry,
            geometry.region,
            scale,
        )?;
    }
    Ok(())
}

fn render_surface_regions_fallback(
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
    regions: &[Rect],
) -> Result<(), RenderError> {
    let geometry = Geometry::new(resources, surface, scale)?;
    pocket_render::validate(words, geometry.viewport).map_err(|_| RenderError::InvalidFrame)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    for &region in regions {
        let root = physical(region).intersect(geometry.region);
        if root.x0 >= root.x1 || root.y0 >= root.y1 {
            continue;
        }
        for y in root.y0..root.y1 {
            target.clear_span(
                (y * geometry.width + root.x0) as usize,
                (root.x1 - root.x0) as usize,
            );
        }
        for operation in pocket_render::DrawOps::new(words, geometry.viewport) {
            let operation = operation.map_err(|_| RenderError::InvalidFrame)?;
            render_one(resources, &operation, &mut target, geometry, root, scale)?;
        }
    }
    Ok(())
}

/// The interpreter over an acquired surface under `clip`, optionally after
/// clearing it: what `render_one` runs for one operation, for the
/// differential tests.
#[cfg(test)]
pub(crate) fn interpret_for_test(
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
    clip: Clip,
    clear: bool,
) {
    let geometry = Geometry::new(resources, surface, scale).expect("test surface");
    let mut target = SurfaceTarget::new(surface, geometry);
    if clear {
        clear_black_rect(&mut target, geometry.width, clip);
    }
    render_scaled_clipped(
        resources,
        words,
        &mut target,
        geometry.width,
        scale as i32,
        clip,
    );
}

/// Physical rectangle as a clip. Coordinates saturate at `i32::MAX`, beyond
/// any acquired region.
fn physical(rect: Rect) -> Clip {
    let bound = |value: u64| value.min(i32::MAX as u64) as i32;
    Clip {
        x0: bound(u64::from(rect.x)),
        y0: bound(u64::from(rect.y)),
        x1: bound(u64::from(rect.x) + u64::from(rect.width)),
        y1: bound(u64::from(rect.y) + u64::from(rect.height)),
    }
}

/// Draw one decoded operation over existing target pixels without clearing.
/// The operation retains its global viewport coordinates and inherited clip.
/// This is the ordered software fallback for CPU-visible targets; a driver
/// must drain earlier GPU work and make caches visible before calling it.
///
/// SCISSOR/SCISSOR_POP do no drawing because `Operation::clip` already holds
/// the decoder's current clip. TEXT_RUN and TEXT_RUN_XF retain the software
/// path's skip behavior. Records with mismatched opcode or length are rejected.
pub fn render_operation(
    resources: &(impl RenderResources + ?Sized),
    operation: &Operation<'_>,
    surface: &mut Surface<'_>,
    scale: u32,
) -> Result<(), RenderError> {
    if operation.words.first().copied() != Some(operation.opcode)
        || word_len(operation.words, 0).map_err(|_| RenderError::InvalidFrame)?
            != operation.words.len()
    {
        return Err(RenderError::InvalidFrame);
    }
    let geometry = Geometry::new(resources, surface, scale)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    render_one(
        resources,
        operation,
        &mut target,
        geometry,
        geometry.region,
        scale,
    )
}

fn render_one(
    resources: &(impl RenderResources + ?Sized),
    operation: &Operation<'_>,
    target: &mut SurfaceTarget<'_>,
    geometry: Geometry,
    root: Clip,
    scale: u32,
) -> Result<(), RenderError> {
    if matches!(
        operation.opcode,
        draw_op::SCISSOR | draw_op::SCISSOR_POP | draw_op::TEXT_RUN | draw_op::TEXT_RUN_XF
    ) {
        return Ok(());
    }
    let logical = operation.clip.intersect(geometry.viewport);
    if logical.is_empty() {
        return Ok(());
    }
    let scale = scale as i32;
    let clip = Clip {
        x0: logical.x0 * scale,
        y0: logical.y0 * scale,
        x1: logical.x1 * scale,
        y1: logical.y1 * scale,
    }
    .intersect(root);
    if clip.x0 >= clip.x1 || clip.y0 >= clip.y1 {
        return Ok(());
    }
    // Strip-level AABB early reject for triangles before texture lookup and UV
    // validation: on strip displays (or ESP-PPA per-operation software fallback),
    // ~80% of mesh triangles do not intersect the active strip.
    if operation.opcode == draw_op::TEX_TRI && operation.words.len() == 12 {
        let (x0, y0) = super::xy(operation.words[2], scale);
        let (x1, y1) = super::xy(operation.words[5], scale);
        let (x2, y2) = super::xy(operation.words[8], scale);
        if x0.max(x1).max(x2) <= clip.x0
            || x0.min(x1).min(x2) >= clip.x1
            || y0.max(y1).max(y2) <= clip.y0
            || y0.min(y1).min(y2) >= clip.y1
        {
            return Ok(());
        }
    } else if operation.opcode == draw_op::TRI && operation.words.len() == 7 {
        let (x0, y0) = super::xy(operation.words[1], scale);
        let (x1, y1) = super::xy(operation.words[2], scale);
        let (x2, y2) = super::xy(operation.words[3], scale);
        if x0.max(x1).max(x2) <= clip.x0
            || x0.min(x1).min(x2) >= clip.x1
            || y0.max(y1).max(y2) <= clip.y0
            || y0.min(y1).min(y2) >= clip.y1
        {
            return Ok(());
        }
    }
    let resources = OperationResources::new(resources, operation, scale as u32)?;
    render_record(
        &resources,
        operation.words,
        0,
        target,
        geometry.width,
        scale,
        clip,
    );
    Ok(())
}

/// Fetch once per operation and retain the validated views. A public resource
/// provider may return a different view on its next lookup, so validation and
/// drawing must use the same borrow.
pub struct OperationResources<'a, R: RenderResources + ?Sized> {
    source: &'a R,
    texture: Option<TexView<'a>>,
    font: Option<FontView<'a>>,
}

impl<'a, R: RenderResources + ?Sized> OperationResources<'a, R> {
    pub fn new(source: &'a R, operation: &Operation<'_>, scale: u32) -> Result<Self, RenderError> {
        if !(1..=MAX_RENDER_SCALE).contains(&scale)
            || operation.words.first().copied() != Some(operation.opcode)
            || word_len(operation.words, 0).map_err(|_| RenderError::InvalidFrame)?
                != operation.words.len()
        {
            return Err(RenderError::InvalidFrame);
        }
        let mut result = Self {
            source,
            texture: None,
            font: None,
        };
        match operation.opcode {
            draw_op::TEX_QUAD | draw_op::TEX_TRI => {
                if let Some(view) = source.texture(operation.words[1] as i32) {
                    if !validate_texture(&view)? {
                        return Ok(result);
                    }
                    let coordinates: &[usize] = if operation.opcode == draw_op::TEX_QUAD {
                        &[4, 5, 6, 7]
                    } else {
                        &[3, 4, 6, 7, 9, 10]
                    };
                    for (index, &word) in coordinates.iter().enumerate() {
                        let uv = f32::from_bits(operation.words[word]);
                        let extent = if index % 2 == 0 { view.w } else { view.h };
                        if !uv.is_finite()
                            || (view.linear
                                && uv.abs() * extent as f32 * 256.0 > i32::MAX as f32 / 4.0)
                        {
                            return Err(RenderError::InvalidFrame);
                        }
                    }
                    result.texture = Some(view);
                }
            }
            draw_op::GLYPH_RUN => {
                if let Some(view) = source.font_atlas(operation.words[1] as u8) {
                    if operation.words[3..]
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .any(|pair| (pair[1] as u16) < view.glyph_count)
                    {
                        validate_font(&view, scale)?;
                        result.font = Some(view);
                    }
                }
            }
            _ => {}
        }
        Ok(result)
    }
}

impl<R: RenderResources + ?Sized> RenderResources for OperationResources<'_, R> {
    fn viewport(&self) -> (f32, f32) {
        self.source.viewport()
    }
    fn raster_revision(&self) -> u64 {
        self.source.raster_revision()
    }
    fn texture(&self, _: i32) -> Option<TexView<'_>> {
        self.texture
    }
    fn font_atlas(&self, _: u8) -> Option<FontView<'_>> {
        self.font
    }
    fn texture_revision(&self, handle: i32) -> Option<u64> {
        self.source.texture_revision(handle)
    }
    fn font_revision(&self, slot: u8) -> Option<u64> {
        self.source.font_revision(slot)
    }
    fn font_texture_width(&self, slot: u8) -> Option<u32> {
        self.source.font_texture_width(slot)
    }
}

fn validate_texture(view: &TexView<'_>) -> Result<bool, RenderError> {
    let bpp = match view.psm {
        psm::PSM_8888 => 4,
        psm::PSM_5650 | psm::PSM_4444 => 2,
        psm::PSM_T8 => 1,
        _ => return Ok(false),
    };
    let pixels = view
        .w
        .checked_mul(view.h)
        .ok_or(RenderError::InvalidFrame)?;
    let bytes = (pixels as usize)
        .checked_mul(bpp)
        .ok_or(RenderError::InvalidFrame)?;
    if view.w == 0
        || view.h == 0
        || pixels > i32::MAX as u32
        || bytes > view.pixels.len()
        || (view.psm == psm::PSM_T8 && view.palette.is_none_or(|palette| palette.len() < 1024))
    {
        return Err(RenderError::InvalidFrame);
    }
    Ok(true)
}

fn validate_font(view: &FontView<'_>, scale: u32) -> Result<(), RenderError> {
    let density = view.raster_density as u32;
    if density == 0 || view.cell_w == 0 || view.cell_h == 0 {
        return Err(RenderError::InvalidFrame);
    }
    let coverage_w = view
        .cell_w
        .checked_mul(density)
        .ok_or(RenderError::InvalidFrame)?;
    let coverage_h = view
        .cell_h
        .checked_mul(density)
        .ok_or(RenderError::InvalidFrame)?;
    let bytes = (coverage_w as usize)
        .checked_mul(coverage_h as usize)
        .and_then(|cell| cell.checked_mul(view.glyph_count as usize))
        .ok_or(RenderError::InvalidFrame)?;
    if bytes > view.bitmap.len() || coverage_w > i32::MAX as u32 || coverage_h > i32::MAX as u32 {
        return Err(RenderError::InvalidFrame);
    }
    for logical in [view.cell_w, view.cell_h] {
        let physical = u64::from(logical) * u64::from(scale);
        if physical + (i16::MAX as u64) * u64::from(scale) > i32::MAX as u64
            || (2 * physical - 1) * u64::from(density) > i32::MAX as u64
        {
            return Err(RenderError::InvalidFrame);
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Geometry {
    viewport: DamageRect,
    width: i32,
    height: i32,
    region: Clip,
}

impl Geometry {
    fn new(
        resources: &(impl RenderResources + ?Sized),
        surface: &Surface<'_>,
        scale: u32,
    ) -> Result<Self, RenderError> {
        if !(1..=MAX_RENDER_SCALE).contains(&scale) || !FORMATS.contains(&surface.format()) {
            return Err(RenderError::Unsupported);
        }
        let (viewport_w, viewport_h) = resources.viewport();
        if !viewport_w.is_finite()
            || !viewport_h.is_finite()
            || viewport_w < 1.0
            || viewport_h < 1.0
            || viewport_w >= i32::MAX as f32
            || viewport_h >= i32::MAX as f32
        {
            return Err(RenderError::InvalidFrame);
        }
        let viewport = DamageRect::new(0, 0, viewport_w as i32, viewport_h as i32);
        let width = viewport
            .x1
            .checked_mul(scale as i32)
            .ok_or(RenderError::InvalidFrame)?;
        let height = viewport
            .y1
            .checked_mul(scale as i32)
            .ok_or(RenderError::InvalidFrame)?;
        width.checked_mul(height).ok_or(RenderError::InvalidFrame)?;
        let region = surface.region();
        let x1 = region
            .x
            .checked_add(region.width)
            .ok_or(RenderError::InvalidFrame)?;
        let y1 = region
            .y
            .checked_add(region.height)
            .ok_or(RenderError::InvalidFrame)?;
        if x1 > width as u32 || y1 > height as u32 {
            return Err(RenderError::InvalidFrame);
        }
        Ok(Self {
            viewport,
            width,
            height,
            region: Clip {
                x0: region.x as i32,
                y0: region.y as i32,
                x1: x1 as i32,
                y1: y1 as i32,
            },
        })
    }
}

/// Full-viewport pixel offsets map to the acquired region's strided bytes.
/// RGB565 accesses use byte pairs when unaligned so no pointer alignment is assumed.
struct SurfaceTarget<'a> {
    pixels: &'a mut [u8],
    format: PixelFormat,
    stride: usize,
    bytes_per_pixel: usize,
    geometry: Geometry,
    rows: Option<(usize, usize)>,
}

impl<'a> SurfaceTarget<'a> {
    fn new(surface: &'a mut Surface<'_>, geometry: Geometry) -> Self {
        let format = surface.format();
        let stride = surface.stride_bytes();
        let bytes_per_pixel = format.bits_per_pixel() / 8;
        let width = geometry.width as usize;
        let region = geometry.region;
        let rows = (region.x0 == 0 && region.x1 == geometry.width && stride == width * bytes_per_pixel)
            .then(|| (region.y0 as usize * width, region.y1 as usize * width));
        Self {
            pixels: surface.pixels_mut(),
            format,
            stride,
            bytes_per_pixel,
            geometry,
            rows,
        }
    }

    #[inline]
    fn local_offset(&self, full_offset: usize, length: usize) -> usize {
        if let Some((first, end)) = self.rows {
            let width = self.geometry.width as usize;
            assert!(
                full_offset >= first
                    && full_offset < end
                    && (length <= 1 || length <= width - full_offset % width),
                "raster write escaped the acquired surface"
            );
            return (full_offset - first) * self.bytes_per_pixel;
        }
        let y = full_offset / self.geometry.width as usize;
        let x = full_offset % self.geometry.width as usize;
        let region = self.geometry.region;
        assert!(
            x >= region.x0 as usize
                && x < region.x1 as usize
                && length <= region.x1 as usize - x
                && y >= region.y0 as usize
                && y < region.y1 as usize,
            "raster write escaped the acquired surface"
        );
        (y - region.y0 as usize) * self.stride + (x - region.x0 as usize) * self.bytes_per_pixel
    }
}

#[inline]
fn blend_rgb565_bytes(pixel: &mut [u8; 2], r: u32, g: u32, b: u32, a: u32) {
    if a >= 255 {
        *pixel = pack_rgb565(r, g, b).to_le_bytes();
        return;
    }
    if a == 0 {
        return;
    }
    let mut value = u16::from_le_bytes(*pixel);
    blend_rgb565_pixel(&mut value, r, g, b, a);
    *pixel = value.to_le_bytes();
}

impl RenderTarget for SurfaceTarget<'_> {
    fn pixel_len(&self) -> usize {
        self.geometry.width as usize * self.geometry.height as usize
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        let local = self.local_offset(offset, 1);
        match self.format {
            PixelFormat::Rgb565 => {
                let mut pixel = u16::from_le_bytes([self.pixels[local], self.pixels[local + 1]]);
                blend_rgb565_pixel(&mut pixel, r, g, b, a);
                self.pixels[local..local + 2].copy_from_slice(&pixel.to_le_bytes());
            }
            PixelFormat::Rgba8888 => RgbaTarget::<false> {
                bytes: &mut self.pixels[local..local + 4],
            }
            .blend(0, r, g, b, a),
            PixelFormat::Argb8888 => RgbaTarget::<true> {
                bytes: &mut self.pixels[local..local + 4],
            }
            .blend(0, r, g, b, a),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn fill_opaque(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32) {
        if len == 0 {
            return;
        }
        let local = self.local_offset(start, len);
        let span = &mut self.pixels[local..local + len * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgb565 => fill_opaque_rgb565_bytes(span, pack_rgb565(r, g, b)),
            PixelFormat::Rgba8888 => fill_opaque_span::<false>(span, r, g, b),
            PixelFormat::Argb8888 => fill_opaque_span::<true>(span, r, g, b),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    #[inline]
    fn clear_span(&mut self, start: usize, len: usize) {
        if len == 0 {
            return;
        }
        let local = self.local_offset(start, len);
        let span = &mut self.pixels[local..local + len * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgb565 => span.fill(0),
            PixelFormat::Rgba8888 => fill_opaque_span::<false>(span, 0, 0, 0),
            PixelFormat::Argb8888 => fill_opaque_span::<true>(span, 0, 0, 0),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn fill_rect_translucent(
        &mut self,
        stride: i32,
        c: Clip,
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        let row_pixels = (c.x1 - c.x0) as usize;
        let rows = (c.y1 - c.y0) as usize;
        if row_pixels == 0 || rows == 0 || a == 0 {
            return;
        }
        if self.format == PixelFormat::Rgb565 && row_pixels * rows >= RGB565_LUT_MIN_PIXELS {
            let lut = Rgb565BlendLut::new(r, g, b, a);
            for y in c.y0..c.y1 {
                let start = (y * stride + c.x0) as usize;
                let local = self.local_offset(start, row_pixels);
                let span = &mut self.pixels[local..local + row_pixels * 2];
                if let Some(words) = aligned_words_mut::<u16>(span) {
                    blend_rgb565_lut_words(words, &lut);
                } else {
                    blend_rgb565_lut_bytes(span, &lut);
                }
            }
            return;
        }
        for y in c.y0..c.y1 {
            self.blend_fill((y * stride + c.x0) as usize, row_pixels, r, g, b, a);
        }
    }

    fn blend_fill(&mut self, start: usize, len: usize, r: u32, g: u32, b: u32, a: u32) {
        if len == 0 || a == 0 {
            return;
        }
        if a >= 255 {
            self.fill_opaque(start, len, r, g, b);
            return;
        }
        let local = self.local_offset(start, len);
        let span = &mut self.pixels[local..local + len * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgb565 => {
                if len >= RGB565_LUT_MIN_PIXELS {
                    let lut = Rgb565BlendLut::new(r, g, b, a);
                    if let Some(words) = aligned_words_mut::<u16>(span) {
                        blend_rgb565_lut_words(words, &lut);
                    } else {
                        blend_rgb565_lut_bytes(span, &lut);
                    }
                } else if let Some(words) = aligned_words_mut::<u16>(span) {
                    blend_rgb565_fill_words_le(words, r, g, b, a);
                } else {
                    for pixel in span.as_chunks_mut::<2>().0.iter_mut() {
                        blend_rgb565_bytes(pixel, r, g, b, a);
                    }
                }
            }
            PixelFormat::Rgba8888 => blend_rgba_fill_span::<false>(span, r, g, b, a),
            PixelFormat::Argb8888 => blend_rgba_fill_span::<true>(span, r, g, b, a),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        if colors.is_empty() {
            return;
        }
        let local = self.local_offset(start, colors.len());
        let span = &mut self.pixels[local..local + colors.len() * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgb565 => {
                if let Some(words) = aligned_words_mut::<u16>(span) {
                    blend_rgb565_span_words_le(words, colors);
                } else {
                    for (pixel, &color) in span.as_chunks_mut::<2>().0.iter_mut().zip(colors) {
                        let a = color >> 24;
                        if a != 0 {
                            let (r, g, b, _) = channels(color);
                            blend_rgb565_bytes(pixel, r, g, b, a);
                        }
                    }
                }
            }
            PixelFormat::Rgba8888 => blend_rgba_span_colors::<false>(span, colors),
            PixelFormat::Argb8888 => blend_rgba_span_colors::<true>(span, colors),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn blend_coverage(
        &mut self,
        start: usize,
        coverages: &[u8],
        r: u32,
        g: u32,
        b: u32,
        a: u32,
    ) {
        if coverages.is_empty() || a == 0 {
            return;
        }
        let local = self.local_offset(start, coverages.len());
        let span = &mut self.pixels[local..local + coverages.len() * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgb565 => {
                if let Some(words) = aligned_words_mut::<u16>(span) {
                    blend_coverage_rgb565_words(words, coverages, r, g, b, a);
                } else {
                    blend_coverage_rgb565_bytes(span, coverages, r, g, b, a);
                }
            }
            PixelFormat::Rgba8888 => blend_coverage_rgba_span::<false>(span, coverages, r, g, b, a),
            PixelFormat::Argb8888 => blend_coverage_rgba_span::<true>(span, coverages, r, g, b, a),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        let local = self.local_offset(start, count);
        let dst = &mut self.pixels[local..local + count * self.bytes_per_pixel];
        let src = &src_bytes[..count * 2];
        match self.format {
            PixelFormat::Rgb565 => {
                if let (Some(src16), Some(dst16)) =
                    (aligned_words::<u16>(src), aligned_words_mut::<u16>(dst))
                {
                    let mut i = 0usize;
                    if (((src16.as_ptr() as usize) | (dst16.as_ptr() as usize)) & 2) == 0 {
                        let pairs = count / 2;
                        let src32 = unsafe {
                            core::slice::from_raw_parts(src16.as_ptr().cast::<u32>(), pairs)
                        };
                        let dst32 = unsafe {
                            core::slice::from_raw_parts_mut(dst16.as_mut_ptr().cast::<u32>(), pairs)
                        };
                        for (d, &s) in dst32.iter_mut().zip(src32) {
                            let w = u32::from_le(s);
                            let swapped = ((w & 0x001f_001f) << 11)
                                | (w & 0x07e0_07e0)
                                | ((w >> 11) & 0x001f_001f);
                            *d = swapped.to_le();
                        }
                        i = pairs * 2;
                    }
                    while i < count {
                        dst16[i] = bgr565_to_rgb565(u16::from_le(src16[i])).to_le();
                        i += 1;
                    }
                } else {
                    for (d, s) in dst
                        .as_chunks_mut::<2>()
                        .0
                        .iter_mut()
                        .zip(src.as_chunks::<2>().0)
                    {
                        *d = bgr565_to_rgb565(u16::from_le_bytes(*s)).to_le_bytes();
                    }
                }
            }
            PixelFormat::Rgba8888 => blit_psm5650_to_rgba_span::<false>(dst, src),
            PixelFormat::Argb8888 => blit_psm5650_to_rgba_span::<true>(dst, src),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        let local = self.local_offset(start, count);
        let dst = &mut self.pixels[local..local + count * self.bytes_per_pixel];
        let src = &src_bytes[..count * 4];
        match self.format {
            PixelFormat::Rgb565 => {
                if let Some(words) = aligned_words_mut::<u16>(dst) {
                    blit_psm8888_to_rgb565_words(words, src);
                } else {
                    blit_psm8888_to_rgb565_bytes(dst, src);
                }
            }
            PixelFormat::Rgba8888 => blit_psm8888_to_rgba_span::<false>(dst, src),
            PixelFormat::Argb8888 => blit_psm8888_to_rgba_span::<true>(dst, src),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn copy_first_row(&mut self, stride: i32, c: Clip) -> bool {
        let len = (c.x1 - c.x0) as usize;
        if len == 0 || c.y1 - c.y0 <= 1 {
            return true;
        }
        let row_bytes = len * self.bytes_per_pixel;
        let src_local = self.local_offset((c.y0 * stride + c.x0) as usize, len);
        for py in (c.y0 + 1)..c.y1 {
            let dst_local = self.local_offset((py * stride + c.x0) as usize, len);
            self.pixels
                .copy_within(src_local..src_local + row_bytes, dst_local);
        }
        true
    }

    #[cfg(target_endian = "little")]
    #[inline(always)]
    fn rgb565_rect_ptr(
        &mut self,
        min_x: i32,
        max_x: i32,
        min_y: i32,
        max_y: i32,
        _stride: i32,
    ) -> Option<(*mut u16, usize)> {
        if self.format != PixelFormat::Rgb565
            || (self.stride & 1) != 0
            || (self.pixels.as_ptr() as usize & 1) != 0
            || min_x >= max_x
            || min_y >= max_y
        {
            return None;
        }
        let region = self.geometry.region;
        if min_x < region.x0 || max_x > region.x1 || min_y < region.y0 || max_y > region.y1 {
            return None;
        }
        let row0 = ((min_y - region.y0) as usize)
            .checked_mul(self.stride)?
            .checked_add(((min_x - region.x0) as usize).checked_mul(2)?)?;
        let last_end = ((max_y - 1 - region.y0) as usize)
            .checked_mul(self.stride)?
            .checked_add(((max_x - region.x0) as usize).checked_mul(2)?)?;
        if last_end > self.pixels.len() {
            return None;
        }
        let ptr = unsafe { self.pixels.as_mut_ptr().add(row0).cast::<u16>() };
        Some((ptr, self.stride >> 1))
    }
}

#[derive(Clone, Copy)]
struct BandJob {
    y0: i32,
    y1: i32,
    roots_start: u32,
    roots_end: u32,
}

/// Reusable horizontal band job table for lock-free multi-core rendering over a
/// shared [`RasterRenderer`].
pub struct ParallelBandPlan {
    jobs: Vec<BandJob>,
    roots: Vec<Clip>,
    dirty_scratch: Vec<Clip>,
    indexed: bool,
    geometry: Geometry,
    format: PixelFormat,
    stride: usize,
    scale: u32,
}

impl Default for ParallelBandPlan {
    fn default() -> Self {
        Self::new()
    }
}

impl ParallelBandPlan {
    pub const fn new() -> Self {
        Self {
            jobs: Vec::new(),
            roots: Vec::new(),
            dirty_scratch: Vec::new(),
            indexed: false,
            geometry: Geometry {
                viewport: DamageRect::new(0, 0, 0, 0),
                width: 0,
                height: 0,
                region: Clip {
                    x0: 0,
                    y0: 0,
                    x1: 0,
                    y1: 0,
                },
            },
            format: PixelFormat::Rgb565,
            stride: 0,
            scale: 1,
        }
    }

    fn clear_active(&mut self) {
        self.jobs.clear();
        self.roots.clear();
    }

    /// Release all retained job-table heap capacity when idle.
    pub fn shrink_to_fit(&mut self) {
        self.clear_active();
        self.dirty_scratch.clear();
        self.jobs.shrink_to_fit();
        self.roots.shrink_to_fit();
        self.dirty_scratch.shrink_to_fit();
    }

    /// Number of non-empty horizontal band jobs prepared for the active frame.
    #[inline]
    pub fn job_count(&self) -> usize {
        self.jobs.len()
    }

    /// Disjoint `(byte_offset, byte_len)` inside the prepared target surface's
    /// pixel slice owned exclusively by `job_index`.
    #[inline]
    pub fn job_byte_range(&self, job_index: usize) -> Option<(usize, usize)> {
        let job = *self.jobs.get(job_index)?;
        let reg = self.geometry.region;
        let reg_w = (reg.x1 - reg.x0) as usize;
        let job_h = (job.y1 - job.y0) as usize;
        if reg_w == 0 || job_h == 0 {
            return None;
        }
        let bpp = self.format.bits_per_pixel() / 8;
        let row_bytes = reg_w.checked_mul(bpp)?;
        let offset = ((job.y0 - reg.y0) as usize).checked_mul(self.stride)?;
        let len = (job_h - 1)
            .checked_mul(self.stride)
            .and_then(|prefix| prefix.checked_add(row_bytes))?;
        Some((offset, len))
    }

    /// Split `surface` safely into `(job_index, band_pixels)` non-overlapping
    /// mutable byte slices matching the prepared band plan.
    pub fn split_surface_bands<'a>(
        &self,
        surface: &'a mut Surface<'_>,
    ) -> Result<Vec<(usize, &'a mut [u8])>, RenderError> {
        let reg = surface.region();
        let expected = self.geometry.region;
        if surface.format() != self.format
            || surface.stride_bytes() != self.stride
            || reg.x as i32 != expected.x0
            || reg.y as i32 != expected.y0
            || (reg.x + reg.width) as i32 != expected.x1
            || (reg.y + reg.height) as i32 != expected.y1
        {
            return Err(RenderError::InvalidFrame);
        }
        let mut out = Vec::with_capacity(self.jobs.len());
        let mut rest = surface.pixels_mut();
        let mut base = 0usize;
        for idx in 0..self.jobs.len() {
            let (offset, len) = self.job_byte_range(idx).ok_or(RenderError::InvalidFrame)?;
            if offset < base || offset - base + len > rest.len() {
                return Err(RenderError::InvalidFrame);
            }
            let (_, after_skip) = rest.split_at_mut(offset - base);
            let (band_slice, tail) = after_skip.split_at_mut(len);
            out.push((idx, band_slice));
            rest = tail;
            base = offset + len;
        }
        Ok(out)
    }

    /// Render `job_index` directly into its disjoint `band_pixels` slice
    /// (starting at row `job.y0` of the target surface), preserving unmodified
    /// retained pixels outside the frame's damage list.
    pub fn render_band(
        &self,
        renderer: &RasterRenderer,
        resources: &(impl RenderResources + ?Sized),
        words: &[u32],
        job_index: usize,
        band_pixels: &mut [u8],
    ) -> Result<(), RenderError> {
        let job = *self.jobs.get(job_index).ok_or(RenderError::InvalidFrame)?;
        let (_, needed) = self.job_byte_range(job_index).ok_or(RenderError::InvalidFrame)?;
        if band_pixels.len() < needed {
            return Err(RenderError::InvalidFrame);
        }
        let job_roots = &self.roots[job.roots_start as usize..job.roots_end as usize];
        let reg = self.geometry.region;
        let reg_w = (reg.x1 - reg.x0) as u32;
        let job_h = (job.y1 - job.y0) as u32;
        let band_rect = Rect::new(reg.x0 as u32, job.y0 as u32, reg_w, job_h);
        let band_geom = Geometry {
            region: Clip {
                x0: reg.x0,
                y0: job.y0,
                x1: reg.x1,
                y1: job.y1,
            },
            ..self.geometry
        };

        let mut band_surface =
            Surface::new(&mut band_pixels[..needed], band_rect, self.stride, self.format)
                .map_err(|_| RenderError::InvalidFrame)?;
        let mut target = SurfaceTarget::new(&mut band_surface, band_geom);
        if self.indexed {
            return render_indexed_roots(
                resources,
                words,
                &renderer.scene,
                &mut target,
                band_geom,
                job_roots,
                self.scale,
            );
        }
        for &root in job_roots {
            if root.x0 >= root.x1 || root.y0 >= root.y1 {
                continue;
            }
            for y in root.y0..root.y1 {
                target.clear_span(
                    (y * band_geom.width + root.x0) as usize,
                    (root.x1 - root.x0) as usize,
                );
            }
            for operation in pocket_render::DrawOps::new(words, band_geom.viewport) {
                let operation = operation.map_err(|_| RenderError::InvalidFrame)?;
                render_one(
                    resources,
                    &operation,
                    &mut target,
                    band_geom,
                    root,
                    self.scale,
                )?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "../tests/support/mod.rs"]
mod test_support;

#[cfg(test)]
mod parallel_band_tests {
    extern crate std;

    use super::*;
    use core::sync::atomic::{AtomicUsize, Ordering};
    use std::{sync::Mutex, thread, vec, vec::Vec};
    use test_support::{fixture, random_list, Rng};

    fn assert_send_sync<T: Send + Sync>() {}

    #[test]
    fn parallel_band_types_are_send_and_sync() {
        assert_send_sync::<RasterRenderer>();
        assert_send_sync::<ParallelBandPlan>();
    }

    #[test]
    fn parallel_bands_match_single_core_across_formats_and_damage() {
        let mut rng = Rng(0x53a3_c0de_2026_0798);
        for case in 0..24u64 {
            let res = fixture(0x1000 + case, 116, 98);
            let words = random_list(&mut rng, 116, 98, true);
            let scale = if case % 3 == 0 { 2 } else { 1 };
            let phys_w = 116u32 * scale;
            let phys_h = 98u32 * scale;

            let format = match case % 3 {
                0 => PixelFormat::Rgb565,
                1 => PixelFormat::Rgba8888,
                _ => PixelFormat::Argb8888,
            };
            let bpp = format.bits_per_pixel() / 8;
            let extra_pad = match case % 4 {
                0 => 0usize,
                1 => 4,
                2 => 2,
                _ => 1,
            };
            let region = if case % 5 == 0 {
                Rect::new(6, 7, phys_w - 13, phys_h - 15)
            } else {
                Rect::new(0, 0, phys_w, phys_h)
            };
            let stride = region.width as usize * bpp + extra_pad;
            let buf_len = stride * region.height as usize;

            let mut damage = Vec::new();
            if case % 2 == 1 {
                let count = (case % 5) as usize + 1;
                for _ in 0..count {
                    let x = rng.range(0, phys_w as i32 - 1) as u32;
                    let y = rng.range(0, phys_h as i32 - 1) as u32;
                    let w = rng.range(1, (phys_w - x).min(64) as i32) as u32;
                    let h = rng.range(1, (phys_h - y).min(64) as i32) as u32;
                    damage.push(Rect::new(x, y, w, h));
                }
            }

            let pattern: Vec<u8> = (0..buf_len)
                .map(|i| ((i.wrapping_mul(73).wrapping_add(case as usize * 19)) & 0xff) as u8)
                .collect();

            let mut expected = pattern.clone();
            {
                let mut surf = Surface::new(&mut expected, region, stride, format).unwrap();
                if damage.is_empty() {
                    render_surface(&res, &words, &mut surf, scale).unwrap();
                } else {
                    render_surface_regions(&res, &words, &mut surf, scale, &damage).unwrap();
                }
            }

            for &band_rows in &[8u32, 16, 32] {
                let mut actual = pattern.clone();
                let mut renderer = RasterRenderer::new(scale).unwrap();
                let mut plan = ParallelBandPlan::new();
                let mut surf = Surface::new(&mut actual, region, stride, format).unwrap();
                let jobs = renderer
                    .prepare_parallel_bands(&mut plan, &res, &words, &surf, &damage, band_rows)
                    .unwrap();
                assert_eq!(jobs, plan.job_count());

                let slices = plan.split_surface_bands(&mut surf).unwrap();
                assert_eq!(slices.len(), jobs);
                let queue = Mutex::new(slices);
                let stolen = AtomicUsize::new(0);

                thread::scope(|scope| {
                    for worker_id in 0..3usize {
                        let renderer_ref = &renderer;
                        let plan_ref = &plan;
                        let res_ref = &res;
                        let words_ref = &words;
                        let queue_ref = &queue;
                        let stolen_ref = &stolen;
                        scope.spawn(move || loop {
                            let next = {
                                let mut guard = queue_ref.lock().unwrap();
                                if worker_id % 2 == 0 {
                                    guard.pop()
                                } else if !guard.is_empty() {
                                    Some(guard.remove(0))
                                } else {
                                    None
                                }
                            };
                            let Some((job_idx, band_pixels)) = next else {
                                break;
                            };
                            plan_ref
                                .render_band(renderer_ref, res_ref, words_ref, job_idx, band_pixels)
                                .unwrap();
                            stolen_ref.fetch_add(1, Ordering::Relaxed);
                        });
                    }
                });

                assert_eq!(stolen.load(Ordering::Relaxed), jobs);
                assert_eq!(
                    actual, expected,
                    "mismatch on case={case}, format={format:?}, band_rows={band_rows}"
                );
            }
        }
    }

    #[test]
    fn parallel_bands_reject_invalid_band_rows_and_empty_damage_validates_list() {
        let res = fixture(0x9999, 32, 32);
        let mut pixels = vec![0x5au8; 32 * 32 * 2];
        let surf = Surface::new(&mut pixels, Rect::new(0, 0, 32, 32), 64, PixelFormat::Rgb565)
            .unwrap();
        let mut renderer = RasterRenderer::new(1).unwrap();
        let mut plan = ParallelBandPlan::new();

        assert_eq!(
            renderer.prepare_parallel_bands(&mut plan, &res, &[], &surf, &[], 17),
            Err(RenderError::Unsupported)
        );
        assert_eq!(
            renderer.prepare_parallel_bands(&mut plan, &res, &[], &surf, &[], 64),
            Err(RenderError::Unsupported)
        );

        let outside_damage = [Rect::new(64, 64, 10, 10)];
        assert_eq!(
            renderer
                .prepare_parallel_bands(&mut plan, &res, &[], &surf, &outside_damage, 16)
                .unwrap(),
            0
        );
        // Malformed DrawList is still rejected even when damage clips outside the surface.
        assert_eq!(
            renderer.prepare_parallel_bands(&mut plan, &res, &[0xffff], &surf, &outside_damage, 16),
            Err(RenderError::InvalidFrame)
        );
    }
}
