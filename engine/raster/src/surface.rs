//! Driver entrypoints for bounded, strided CPU surfaces.

use alloc::vec::Vec;
use core::cell::Cell;
use pocket_drivers::{
    DamageRect, FontView, FrameInput, GrayBlitter, PixelFormat, Rect, RenderError,
    RenderResources, Renderer, RendererDescriptor, Surface, Synchronization, Target,
    TargetOwnership, TexView,
};
use pocket_render::{word_len, Operation};
use pocket_spec::{draw_op, tex_format};

#[cfg(not(pocket_simd_blend))]
use super::blend_rgb565_fill_words_le;
use super::gray::GrayTarget;
use super::rgb565::FillBlender;
use super::scene::{band_range_mask, run_region, run_strip, SceneIndex, StripDraw, STRIP_ROWS};
use super::{
    aligned_words, aligned_words_mut, bgr565_to_rgb565, blend_coverage_rgb565_bytes,
    blend_coverage_rgb565_words, blend_coverage_rgba_span,
    blend_rgb565_lut_bytes, blend_rgb565_lut_words, blend_rgb565_pixel, blend_rgb565_span_words_le,
    blend_rgba_fill_span, blend_rgba_span_colors, blit_psm5650_to_rgba_span,
    blit_psm8888_to_rgb565_bytes, blit_psm8888_to_rgb565_words, blit_psm8888_to_rgba_span,
    blit_rgb565_to_rgba_span, channels, fast, fill_opaque_rgb565_bytes, fill_opaque_span,
    pack_rgb565, render_record, render_rect_batch, use_rgb565_lut, Clip, PaletteHint, PaletteKind,
    RenderTarget, Rgb565BlendLut, Rgb565Target, RgbaTarget, Shading, MAX_RENDER_SCALE,
};
#[cfg(test)]
use super::{clear_black_rect, render_scaled_clipped};

const FORMATS: &[PixelFormat] = &[
    PixelFormat::Rgba8888,
    PixelFormat::Argb8888,
    PixelFormat::Rgb565,
    PixelFormat::Gray8,
    PixelFormat::Gray8Class,
];

/// How a [`RasterRenderer`] trades accuracy for speed. `Fast` exists with the
/// `fast` feature of this crate.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[non_exhaustive]
pub enum RasterQuality {
    /// Every blend, bilinear sample and color ramp is rounded per channel.
    /// Nearest textured triangles on Xtensa, RV32 and ARM have 33 alpha
    /// levels in both modes.
    #[default]
    Exact,
    /// On RGB565 surfaces of whole rows, translucent images and triangles
    /// have 33 alpha levels, and so have translucent rectangles where the
    /// background changes from one pixel pair to the next. Scaled and rotated
    /// linear textures are sampled at half texels, and triangle color ramps
    /// change every second pixel. Text, rounded corners, shadows, opaque
    /// images without filtering and translucent rectangles over flat areas
    /// stay exact. The rounding of a pixel can depend on the damage region
    /// that redraws it. Other surfaces are drawn as [`Exact`](Self::Exact).
    #[cfg(feature = "fast")]
    Fast,
}

/// Synchronous software renderer with an explicit physical-pixels-per-logical
/// pixel scale. It compiles a compact 32-row Y-banded spatial index once per
/// unique DrawList and reuses it across all strips and damage regions of the
/// frame, culling operations and background clears occluded by opaque geometry.
pub struct RasterRenderer {
    scale: u32,
    state: RenderState,
}

/// What a renderer keeps between calls. The entry points without a renderer
/// use one for a single call.
struct RenderState {
    scene: SceneIndex,
    palettes: PaletteCache,
    shading: Shading,
    quality: RasterQuality,
}

impl RenderState {
    const fn new() -> Self {
        Self {
            scene: SceneIndex::new(),
            palettes: PaletteCache::new(),
            shading: Shading::new(),
            quality: RasterQuality::Exact,
        }
    }
}

/// Classify white-alpha masks and gray palettes. Reading a palette costs as much
/// as drawing a small corner, and each strip a texture crosses asks again.
struct PaletteCache {
    /// Texture handle, content revision, and answer, by low handle bits.
    entries: [Cell<Option<(i32, u64, PaletteKind)>>; 8],
}

impl PaletteCache {
    const fn new() -> Self {
        Self {
            entries: [const { Cell::new(None) }; 8],
        }
    }

    fn classify(&self, handle: i32, revision: Option<u64>, palette: &[u8]) -> PaletteKind {
        let Some(revision) = revision else {
            return PaletteKind::of(palette);
        };
        let entry = &self.entries[handle as usize % self.entries.len()];
        if let Some((known, at, answer)) = entry.get() {
            if known == handle && at == revision {
                return answer;
            }
        }
        let answer = PaletteKind::of(palette);
        entry.set(Some((handle, revision, answer)));
        answer
    }
}

impl RasterRenderer {
    pub fn new(scale: u32) -> Result<Self, RenderError> {
        if !(1..=MAX_RENDER_SCALE).contains(&scale) {
            return Err(RenderError::Unsupported);
        }
        Ok(Self {
            scale,
            state: RenderState::new(),
        })
    }

    /// Render with `quality` from now on.
    pub fn with_quality(mut self, quality: RasterQuality) -> Self {
        self.state.quality = quality;
        self
    }

    pub fn scale(&self) -> u32 {
        self.scale
    }

    /// Release all cached spatial-index heap capacity when idle.
    pub fn shrink_to_fit(&mut self) {
        self.state.scene.shrink_to_fit();
    }

    /// Heap bytes currently retained by the cached spatial index.
    pub fn index_heap_bytes(&self) -> usize {
        self.state.scene.heap_bytes()
    }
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
                &mut self.state,
                frame.resources,
                &frame.list.words,
                surface,
                self.scale,
                frame.frame,
            ),
            Target::CpuVisible(surface) => render_surface_regions_with_index(
                &mut self.state,
                frame.resources,
                &frame.list.words,
                surface,
                self.scale,
                frame.damage,
                frame.frame,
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
    let mut state = RenderState::new();
    state
        .scene
        .prepare_strict_bands(resources, words, geometry.viewport, scale, band_mask, 0)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    render_indexed_roots(
        resources,
        words,
        &mut state,
        &mut target,
        geometry,
        &[geometry.region],
        scale,
    )
}

fn render_surface_with_index(
    state: &mut RenderState,
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
    frame: u64,
) -> Result<(), RenderError> {
    let geometry = Geometry::new(resources, surface, scale)?;
    if !SceneIndex::can_index(geometry.width, geometry.height, words.len()) {
        return render_surface_fallback(resources, words, surface, scale);
    }
    state
        .scene
        .prepare_strict(resources, words, geometry.viewport, scale, frame)?;
    let mut target = SurfaceTarget::new(surface, geometry);
    render_indexed_roots(
        resources,
        words,
        state,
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
    let mut state = RenderState::new();
    render_surface_regions_with_index(&mut state, resources, words, surface, scale, regions, 0)
}

fn render_surface_regions_with_index(
    state: &mut RenderState,
    resources: &(impl RenderResources + ?Sized),
    words: &[u32],
    surface: &mut Surface<'_>,
    scale: u32,
    regions: &[Rect],
    frame: u64,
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
        state.scene.prepare_strict_bands(
            resources,
            words,
            geometry.viewport,
            scale,
            band_mask,
            frame,
        )?;
        if count == 0 {
            return Ok(());
        }
        let mut target = SurfaceTarget::new(surface, geometry);
        render_indexed_roots(
            resources,
            words,
            state,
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
        state.scene.prepare_strict_bands(
            resources,
            words,
            geometry.viewport,
            scale,
            band_mask,
            frame,
        )?;
        if roots.is_empty() {
            return Ok(());
        }
        let mut target = SurfaceTarget::new(surface, geometry);
        render_indexed_roots(resources, words, state, &mut target, geometry, &roots, scale)
    }
}

/// Contiguous whole-row strip adapter over aconcrete target `T`, eliminating
/// per-span `match format`, `align_to_mut`, and `local_offset` checks when the
/// acquired `Surface` holds tightly packed whole rows (100% of strip displays
/// and full-frame buffers).
struct OffsetTarget<'s, T> {
    inner: T,
    base: usize,
    total_len: usize,
    shading: &'s mut Shading,
    /// Draw with the [`fast`] kernels if `inner` has them.
    fast: bool,
}

impl<T: RenderTarget> RenderTarget for OffsetTarget<'_, T> {
    const FAST: bool = T::FAST;

    #[inline(always)]
    fn shading(&mut self) -> Option<&mut Shading> {
        Some(self.shading)
    }
    #[inline(always)]
    fn fast(&self) -> bool {
        T::FAST && self.fast
    }
    #[inline(always)]
    fn is_gray(&self) -> bool {
        self.inner.is_gray()
    }
    fn draw_gray(&mut self, start: usize, row: super::gray_texture::Row<'_>) {
        self.inner.draw_gray(start - self.base, row);
    }
    fn blit_gray(
        &mut self,
        start: usize,
        stride: usize,
        rows: super::gray_texture::Rows<'_>,
    ) -> bool {
        self.inner.blit_gray(start - self.base, stride, rows)
    }
    #[inline(always)]
    fn pixel_len(&self) -> usize {
        self.total_len
    }
    #[inline(always)]
    fn rgb565_span(&mut self, start: usize, len: usize) -> Option<&mut [u16]> {
        self.inner.rgb565_span(start - self.base, len)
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
        if self.fast() {
            if let Some((at, stride)) = self.rgb565_rect_ptr(c.x0, c.x1, c.y0, c.y1, stride) {
                let (width, height) = ((c.x1 - c.x0) as usize, (c.y1 - c.y0) as usize);
                // SAFETY: `rgb565_rect_ptr` validated the rectangle.
                unsafe {
                    FillBlender::new([r, g, b, a]).rect_fast(
                        at,
                        stride,
                        width,
                        height,
                        fast::Pair::flat([r, g, b, a]),
                    );
                }
                return;
            }
        }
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
        if self.fast() && (1..255).contains(&a) {
            if let Some(pixels) = self.rgb565_span(start, len) {
                // SAFETY: the rectangle is the one row of `pixels`.
                unsafe {
                    FillBlender::new([r, g, b, a]).rect_fast(
                        pixels.as_mut_ptr(),
                        len,
                        len,
                        1,
                        fast::Pair::flat([r, g, b, a]),
                    );
                }
            }
            return;
        }
        self.inner.blend_fill(start - self.base, len, r, g, b, a);
    }
    #[inline(always)]
    fn blend_span(&mut self, start: usize, colors: &[u32]) {
        if self.fast() {
            if let Some(pixels) = self.rgb565_span(start, colors.len()) {
                fast::blit(pixels, colors);
            }
            return;
        }
        self.inner.blend_span(start - self.base, colors);
    }
    #[cfg(pocket_simd_blend)]
    #[inline(always)]
    fn blend_gouraud_magic(
        &mut self,
        start: usize,
        len: usize,
        num: &mut [u32; 4],
        step: &[u32; 4],
        magic: u32,
        shift: u32,
        const_alpha: u32,
    ) -> usize {
        self.inner
            .blend_gouraud_magic(start - self.base, len, num, step, magic, shift, const_alpha)
    }
    #[inline(always)]
    fn blend_coverage(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        self.inner
            .blend_coverage(start - self.base, coverages, r, g, b, a);
    }
    #[inline(always)]
    fn blend_text(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        self.inner
            .blend_text(start - self.base, coverages, r, g, b, a);
    }
    #[inline(always)]
    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        self.inner.blit_psm5650(start - self.base, src_bytes, count);
    }
    #[inline(always)]
    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        self.inner.blit_rgb565(start - self.base, src_bytes, count);
    }
    #[inline(always)]
    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if let (true, Some(texels)) = (self.fast(), aligned_words::<u32>(&src_bytes[..count * 4]))
        {
            self.blend_span(start, texels);
            return;
        }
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

/// A shorter borrow of a blitter that is held for longer.
fn reborrow<'s>(
    blitter: &'s mut Option<&mut dyn GrayBlitter>,
) -> Option<&'s mut dyn GrayBlitter> {
    match blitter {
        Some(blitter) => Some(&mut **blitter),
        None => None,
    }
}

fn render_indexed_roots<'a, R: RenderResources + ?Sized>(
    resources: &'a R,
    words: &[u32],
    state: &mut RenderState,
    target: &mut SurfaceTarget<'_>,
    geometry: Geometry,
    roots: &[Clip],
    scale: u32,
) -> Result<(), RenderError> {
    if roots.is_empty() {
        return Ok(());
    }
    let RenderState {
        scene,
        palettes,
        shading,
        quality,
    } = state;
    let index = StripIndex { scene, palettes };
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
                        shading,
                        fast: *quality != RasterQuality::Exact,
                    };
                    return render_indexed_roots_typed(
                        resources, words, index, &mut fast, geometry, roots, scale,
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
                    shading,
                    fast: false,
                };
                return render_indexed_roots_typed(
                    resources, words, index, &mut fast, geometry, roots, scale,
                );
            }
            PixelFormat::Argb8888 => {
                let mut fast = OffsetTarget {
                    inner: RgbaTarget::<true> {
                        bytes: &mut target.pixels[..row_pixels * 4],
                    },
                    base: first,
                    total_len,
                    shading,
                    fast: false,
                };
                return render_indexed_roots_typed(
                    resources, words, index, &mut fast, geometry, roots, scale,
                );
            }
            PixelFormat::Gray8 => {
                let mut fast = OffsetTarget {
                    inner: GrayTarget::<false> {
                        bytes: &mut target.pixels[..row_pixels],
                        blitter: reborrow(&mut target.blitter),
                    },
                    base: first,
                    total_len,
                    shading,
                    fast: false,
                };
                return render_indexed_roots_typed(
                    resources, words, index, &mut fast, geometry, roots, scale,
                );
            }
            PixelFormat::Gray8Class => {
                let mut fast = OffsetTarget {
                    inner: GrayTarget::<true> {
                        bytes: &mut target.pixels[..row_pixels * 2],
                        blitter: reborrow(&mut target.blitter),
                    },
                    base: first,
                    total_len,
                    shading,
                    fast: false,
                };
                return render_indexed_roots_typed(
                    resources, words, index, &mut fast, geometry, roots, scale,
                );
            }
            _ => {}
        }
    }
    render_indexed_roots_typed(resources, words, index, target, geometry, roots, scale)
}

/// The parts of [`RenderState`] that drawing reads.
#[derive(Clone, Copy)]
struct StripIndex<'a> {
    scene: &'a SceneIndex,
    palettes: &'a PaletteCache,
}

fn render_indexed_roots_typed<'a, R: RenderResources + ?Sized, T: RenderTarget>(
    resources: &'a R,
    words: &[u32],
    index: StripIndex<'_>,
    target: &mut T,
    geometry: Geometry,
    roots: &[Clip],
    scale: u32,
) -> Result<(), RenderError> {
    let scene = index.scene;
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
                        index,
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

    const STACK_CACHE: usize = 32;
    let mut stack_cache: [Option<(u16, OperationResources<'a, R>)>; STACK_CACHE] =
        [const { None }; STACK_CACHE];
    let mut stack_cache_len = 0usize;
    let mut overflow_cache: Vec<(u16, OperationResources<'a, R>)> = Vec::new();
    let multi_root = roots.len() > 1;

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
                    let can_repeat =
                        multi_root || (indexed.y0 >> 5) != (indexed.y1.saturating_sub(1) >> 5);
                    if can_repeat {
                        for slot_i in 0..stack_cache_len {
                            let hit = match &stack_cache[slot_i] {
                                Some((k, op_res)) if *k == op_idx => {
                                    execute_strip_draw(
                                        op_res,
                                        words,
                                        at,
                                        rect_count,
                                        draw,
                                        target,
                                        stride,
                                        scale_i,
                                        op_res.palette_kind,
                                    );
                                    true
                                }
                                _ => false,
                            };
                            if hit {
                                if !multi_root && draw.y1 >= indexed.y1 {
                                    stack_cache_len -= 1;
                                    stack_cache.swap(slot_i, stack_cache_len);
                                    stack_cache[stack_cache_len] = None;
                                }
                                return Ok(());
                            }
                        }
                        for (k, op_res) in &overflow_cache {
                            if *k == op_idx {
                                execute_strip_draw(
                                    op_res,
                                    words,
                                    at,
                                    rect_count,
                                    draw,
                                    target,
                                    stride,
                                    scale_i,
                                    op_res.palette_kind,
                                );
                                return Ok(());
                            }
                        }
                    }
                    let len = word_len(words, at).map_err(|_| RenderError::InvalidFrame)?;
                    let slice = &words[at..at + len];
                    let op = Operation {
                        opcode,
                        words: slice,
                        clip: geometry.viewport,
                    };
                    let mut op_res = OperationResources::empty(resources);
                    op_res.load(&op, scale, Some(index.palettes))?;
                    execute_strip_draw(
                        &op_res,
                        words,
                        at,
                        rect_count,
                        draw,
                        target,
                        stride,
                        scale_i,
                        op_res.palette_kind,
                    );
                    if multi_root || (can_repeat && draw.y1 < indexed.y1) {
                        if stack_cache_len < STACK_CACHE {
                            stack_cache[stack_cache_len] = Some((op_idx, op_res));
                            stack_cache_len += 1;
                        } else {
                            overflow_cache.push((op_idx, op_res));
                        }
                    }
                } else {
                    execute_strip_draw(
                        resources, words, at, rect_count, draw, target, stride, scale_i, None,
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
    index: StripIndex<'_>,
    draw: StripDraw,
    target: &mut T,
    stride: i32,
    scale: u32,
    scale_i: i32,
) -> Result<(), RenderError> {
    let indexed = index.scene.op(draw.op_index as usize);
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
        let mut op_res = OperationResources::empty(resources);
        op_res.load(&op, scale, Some(index.palettes))?;
        execute_strip_draw(
            &op_res,
            words,
            at,
            rect_count,
            draw,
            target,
            stride,
            scale_i,
            op_res.palette_kind,
        );
    } else {
        execute_strip_draw(
            resources, words, at, rect_count, draw, target, stride, scale_i, None,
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
    palette_kind: Option<PaletteKind>,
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
    let hint = PaletteHint::from_known(palette_kind);
    if draw.has_hole() {
        let (left, right) = draw.left_right_clips();
        render_record(resources, words, at, target, stride, scale_i, left, hint);
        render_record(resources, words, at, target, stride, scale_i, right, hint);
    } else {
        render_record(
            resources,
            words,
            at,
            target,
            stride,
            scale_i,
            draw.full_clip(),
            hint,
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
        PaletteHint::Unknown,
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
    /// Whether an indexed texture's palette is white with alpha equal to the
    /// index, when a renderer looked it up.
    palette_kind: Option<PaletteKind>,
}

impl<'a, R: RenderResources + ?Sized> OperationResources<'a, R> {
    pub fn new(source: &'a R, operation: &Operation<'_>, scale: u32) -> Result<Self, RenderError> {
        let mut result = Self::empty(source);
        result.load(operation, scale, None)?;
        Ok(result)
    }

    #[inline(always)]
    fn empty(source: &'a R) -> Self {
        Self {
            source,
            texture: None,
            font: None,
            palette_kind: None,
        }
    }

    /// Fetch and validate what `operation` reads. `palettes` also classifies
    /// an indexed texture's palette.
    fn load(
        &mut self,
        operation: &Operation<'_>,
        scale: u32,
        palettes: Option<&PaletteCache>,
    ) -> Result<(), RenderError> {
        if !(1..=MAX_RENDER_SCALE).contains(&scale)
            || operation.words.first().copied() != Some(operation.opcode)
            || word_len(operation.words, 0).map_err(|_| RenderError::InvalidFrame)?
                != operation.words.len()
        {
            return Err(RenderError::InvalidFrame);
        }
        match operation.opcode {
            draw_op::TEX_QUAD | draw_op::TEX_TRI => {
                let handle = operation.words[1] as i32;
                if let Some(view) = self.source.texture(handle) {
                    if !validate_texture(&view)? {
                        return Ok(());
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
                    if let (Some(palettes), Some(palette)) = (palettes, view.palette) {
                        self.palette_kind = Some(palettes.classify(
                            handle,
                            self.source.texture_revision(handle),
                            palette,
                        ));
                    }
                    self.texture = Some(view);
                }
            }
            draw_op::GLYPH_RUN => {
                if let Some(view) = self.source.font_atlas(operation.words[1] as u8) {
                    if operation.words[3..]
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .any(|pair| (pair[1] as u16) < view.glyph_count)
                    {
                        validate_font(&view, scale)?;
                        self.font = Some(view);
                    }
                }
            }
            _ => {}
        }
        Ok(())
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
    fn is_glyph_texture(&self, handle: i32) -> bool {
        self.source.is_glyph_texture(handle)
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
    let Some(bpp) = tex_format::bytes_per_pixel(view.format) else {
        return Ok(false);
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
        || (view.format == tex_format::INDEXED8
            && view.palette.is_none_or(|palette| palette.len() < 1024))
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
    /// The owner of the pixels, when it draws luminance textures itself. A
    /// strip of whole rows asks it.
    blitter: Option<&'a mut dyn GrayBlitter>,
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
        let (pixels, blitter) = surface.parts_mut();
        Self {
            pixels,
            format,
            stride,
            bytes_per_pixel,
            geometry,
            rows,
            blitter,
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

#[inline]
fn fill_rgb565_lut_row(span: &mut [u8], lut: &Rgb565BlendLut) {
    if let Some(words) = aligned_words_mut::<u16>(span) {
        blend_rgb565_lut_words(words, lut);
    } else {
        blend_rgb565_lut_bytes(span, lut);
    }
}

#[inline]
fn fill_rgb565_row(span: &mut [u8], r: u32, g: u32, b: u32, a: u32) {
    #[cfg(not(pocket_simd_blend))]
    if let Some(words) = aligned_words_mut::<u16>(span) {
        blend_rgb565_fill_words_le(words, r, g, b, a);
        return;
    }
    // Byte-aligned loads also cover rows starting at odd addresses.
    #[cfg(pocket_simd_blend)]
    let span = {
        let color = [r as u8, g as u8, b as u8, a as u8];
        let done = super::span::fill_565_bytes(span, color);
        &mut span[2 * done..]
    };
    fill_rgb565_scalar_bytes(span, r, g, b, a);
}

#[inline]
fn fill_rgb565_scalar_bytes(span: &mut [u8], r: u32, g: u32, b: u32, a: u32) {
    for pixel in span.as_chunks_mut::<2>().0 {
        blend_rgb565_bytes(pixel, r, g, b, a);
    }
}

/// Draw a span of a gray surface as `GrayTarget` pixels from 0 and return.
/// Other formats fall through.
macro_rules! gray_span {
    ($self:ident, $start:expr, $len:expr, |$target:ident| $draw:expr) => {
        match $self.format {
            PixelFormat::Gray8 => {
                let at = $self.local_offset($start, $len);
                let mut $target = GrayTarget::<false> {
                    bytes: &mut $self.pixels[at..at + $len],
                    blitter: None,
                };
                return $draw;
            }
            PixelFormat::Gray8Class => {
                let at = $self.local_offset($start, $len);
                let mut $target = GrayTarget::<true> {
                    bytes: &mut $self.pixels[at..at + 2 * $len],
                    blitter: None,
                };
                return $draw;
            }
            _ => {}
        }
    };
}

impl RenderTarget for SurfaceTarget<'_> {
    fn is_gray(&self) -> bool {
        matches!(self.format, PixelFormat::Gray8 | PixelFormat::Gray8Class)
    }
    fn draw_gray(&mut self, start: usize, row: super::gray_texture::Row<'_>) {
        gray_span!(self, start, row.len(), |target| target.draw_gray(0, row));
        unreachable!()
    }

    fn pixel_len(&self) -> usize {
        self.geometry.width as usize * self.geometry.height as usize
    }

    fn rgb565_span(&mut self, start: usize, len: usize) -> Option<&mut [u16]> {
        if self.format != PixelFormat::Rgb565 {
            return None;
        }
        let offset = self.local_offset(start, len);
        aligned_words_mut(&mut self.pixels[offset..offset + 2 * len])
    }

    #[inline]
    fn blend(&mut self, offset: usize, r: u32, g: u32, b: u32, a: u32) {
        gray_span!(self, offset, 1, |target| target.blend(0, r, g, b, a));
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
        gray_span!(self, start, len, |target| target.fill_opaque(0, len, r, g, b));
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
        gray_span!(self, start, len, |target| target.clear_span(0, len));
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
        if self.format == PixelFormat::Rgb565 {
            if use_rgb565_lut(row_pixels, rows) {
                let lut = Rgb565BlendLut::new(r, g, b, a);
                for y in c.y0..c.y1 {
                    let local = self.local_offset((y * stride + c.x0) as usize, row_pixels);
                    let span = &mut self.pixels[local..local + row_pixels * 2];
                    fill_rgb565_lut_row(span, &lut);
                }
                return;
            }
            #[cfg(pocket_simd_blend)]
            if !super::span::can_fill_565(row_pixels) {
                for y in c.y0..c.y1 {
                    let local = self.local_offset((y * stride + c.x0) as usize, row_pixels);
                    let span = &mut self.pixels[local..local + row_pixels * 2];
                    fill_rgb565_scalar_bytes(span, r, g, b, a);
                }
                return;
            }
            for y in c.y0..c.y1 {
                let start = (y * stride + c.x0) as usize;
                let local = self.local_offset(start, row_pixels);
                let span = &mut self.pixels[local..local + row_pixels * 2];
                fill_rgb565_row(span, r, g, b, a);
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
        gray_span!(self, start, len, |target| target.blend_fill(0, len, r, g, b, a));
        let local = self.local_offset(start, len);
        let span = &mut self.pixels[local..local + len * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgb565 => {
                if use_rgb565_lut(len, 1) {
                    fill_rgb565_lut_row(span, &Rgb565BlendLut::new(r, g, b, a));
                } else {
                    fill_rgb565_row(span, r, g, b, a);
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
        gray_span!(self, start, colors.len(), |target| target.blend_span(0, colors));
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

    #[cfg(pocket_simd_blend)]
    fn blend_gouraud_magic(
        &mut self,
        start: usize,
        len: usize,
        num: &mut [u32; 4],
        step: &[u32; 4],
        magic: u32,
        shift: u32,
        const_alpha: u32,
    ) -> usize {
        let local = self.local_offset(start, len);
        let span = &mut self.pixels[local..local + len * self.bytes_per_pixel];
        match self.format {
            PixelFormat::Rgba8888 => {
                super::span::gouraud_blend::<false>(span, num, step, magic, shift, const_alpha)
            }
            PixelFormat::Argb8888 => {
                super::span::gouraud_blend::<true>(span, num, step, magic, shift, const_alpha)
            }
            _ => 0,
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
        gray_span!(self, start, coverages.len(), |target| {
            target.blend_coverage(0, coverages, r, g, b, a)
        });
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

    fn blend_text(&mut self, start: usize, coverages: &[u8], r: u32, g: u32, b: u32, a: u32) {
        if coverages.is_empty() || a == 0 {
            return;
        }
        gray_span!(self, start, coverages.len(), |target| {
            target.blend_text(0, coverages, r, g, b, a)
        });
        self.blend_coverage(start, coverages, r, g, b, a);
    }

    fn blit_psm5650(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        gray_span!(self, start, count, |target| target.blit_psm5650(0, src_bytes, count));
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

    fn blit_rgb565(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        gray_span!(self, start, count, |target| target.blit_rgb565(0, src_bytes, count));
        let local = self.local_offset(start, count);
        let dst = &mut self.pixels[local..local + count * self.bytes_per_pixel];
        let src = &src_bytes[..count * 2];
        match self.format {
            PixelFormat::Rgb565 => dst.copy_from_slice(src),
            PixelFormat::Rgba8888 => blit_rgb565_to_rgba_span::<false>(dst, src),
            PixelFormat::Argb8888 => blit_rgb565_to_rgba_span::<true>(dst, src),
            _ => unreachable!("surface format validated before rendering"),
        }
    }

    fn blit_psm8888(&mut self, start: usize, src_bytes: &[u8], count: usize) {
        if count == 0 {
            return;
        }
        gray_span!(self, start, count, |target| target.blit_psm8888(0, src_bytes, count));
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
