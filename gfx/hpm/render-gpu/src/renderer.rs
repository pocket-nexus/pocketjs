//! [`pocket_drivers::Renderer`] over an HPM6880 VG-Lite + PDMA executor.
//!
//! Targets are device-owned RGB565 framebuffers identified by display handles.
//! Submissions remain in flight after `render` returns and complete on the
//! next `render`, `wait`, or `retire`. When `Capabilities::owned_textures` is
//! false and a frame references a borrowed portable texture, the frame drains
//! before `render` returns so borrowed storage is never read past the call.

use alloc::vec::Vec;
use core::sync::atomic::{AtomicUsize, Ordering};

use pocket_drivers::{
    DeviceTarget, FrameInput, PixelFormat, Rect as Region, RenderError, RenderResources, Renderer,
    RendererDescriptor, Synchronization, Target, TargetOwnership,
};
use pocket_raster::MAX_RENDER_SCALE;
use pocket_spec as spec;

use crate::emit::Context;
use crate::executor::{ExecError, Executor};
use crate::geom::{align_up, covering_clip, Clip, Rect};
use crate::plan::{self, PlanItem};
use crate::textures::Textures;

/// Renderer configuration. Executor capabilities are queried from the executor.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RendererConfig {
    /// Physical pixels per logical pixel, 1 through 4.
    pub scale: u32,
    /// Maximum registered textures held in the executor cache at once.
    pub max_textures: usize,
}

impl Default for RendererConfig {
    fn default() -> Self {
        Self {
            scale: 1,
            max_textures: 48,
        }
    }
}

/// Accounting for the last rendered frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RenderStats {
    /// Opaque, translucent, and four-point solid fills submitted to hardware.
    pub gpu_fills: u32,
    /// Linear gradients submitted to hardware.
    pub gpu_gradients: u32,
    /// A8 coverage blends submitted to hardware.
    pub gpu_blends: u32,
    /// Texture blits and four-point texture quads submitted to hardware.
    pub gpu_copies: u32,
    /// DrawList operations rendered on the CPU fallback path.
    pub software_ops: u32,
    pub software_words: u32,
    /// Fences issued before CPU work or plane reuse.
    pub fences: u32,
    /// CPU fallback tile round-trips and physical pixels transferred.
    pub cpu_tiles: u32,
    pub cpu_tile_pixels: u32,
    /// Bands of A8 runs split across multiple plane writes.
    pub mask_bands: u32,
    /// Damage rectangles processed and their total physical area.
    pub damage_regions: u32,
    pub damage_pixels: u32,
}

static OWNERS: AtomicUsize = AtomicUsize::new(1);

#[derive(Debug, PartialEq, Eq)]
pub struct Submission {
    owner: usize,
    id: u64,
}

struct Pending {
    id: u64,
    completion: Option<Result<(), RenderError>>,
}

pub struct HpmGpuRenderer<E: Executor> {
    executor: E,
    owner: usize,
    config: RendererConfig,
    textures: Textures,
    plan: Vec<PlanItem>,
    fallback: Vec<u32>,
    regions: Vec<Clip>,
    mask_index: u8,
    next: u64,
    in_flight: Option<u64>,
    pending: Vec<Pending>,
    stats: RenderStats,
}

impl<E: Executor> HpmGpuRenderer<E> {
    pub fn new(config: RendererConfig, executor: E) -> Result<Self, RenderError> {
        let caps = executor.caps();
        let check_scale = if config.scale == 0 { 1 } else { config.scale };
        let pixel = check_scale * check_scale;
        let min_mask_bytes = align_up(check_scale, caps.mask_row_align.max(1))
            .checked_mul(check_scale)
            .ok_or(RenderError::Unsupported)?;
        if config.scale > MAX_RENDER_SCALE
            || caps.tile_pixels < pixel
            || (caps.a8_blend && caps.mask_bytes < min_mask_bytes)
            || caps.coordinate_limit < check_scale
        {
            return Err(RenderError::Unsupported);
        }
        Ok(Self {
            executor,
            owner: OWNERS.fetch_add(1, Ordering::Relaxed),
            config,
            textures: Textures::new(config.max_textures),
            plan: Vec::new(),
            fallback: Vec::new(),
            regions: Vec::new(),
            mask_index: 0,
            next: 1,
            in_flight: None,
            pending: Vec::new(),
            stats: RenderStats::default(),
        })
    }

    pub fn config(&self) -> RendererConfig {
        self.config
    }

    pub fn stats(&self) -> RenderStats {
        self.stats
    }

    pub fn executor(&self) -> &E {
        &self.executor
    }

    pub fn executor_mut(&mut self) -> &mut E {
        &mut self.executor
    }

    fn complete(&mut self) {
        let Some(id) = self.in_flight.take() else {
            return;
        };
        let result = self.executor.end().map_err(|_| RenderError::Failed);
        if let Some(pending) = self.pending.iter_mut().find(|pending| pending.id == id) {
            pending.completion = Some(result);
        }
    }

    fn render_frame(
        &mut self,
        words: &[u32],
        res: &dyn RenderResources,
        damage: &[Region],
        target: &DeviceTarget,
        id: u64,
    ) -> Result<bool, RenderError> {
        if target.format != PixelFormat::Rgb565 {
            return Err(RenderError::Unsupported);
        }
        let (viewport_w, viewport_h) = res.viewport();
        let (logical_w, logical_h) = (viewport_w as u32, viewport_h as u32);
        let region = Rect {
            x: target.region.x,
            y: target.region.y,
            w: target.region.width,
            h: target.region.height,
        };
        let scale = if self.config.scale != 0 {
            self.config.scale
        } else {
            if logical_w == 0 || logical_h == 0 || region.w == 0 || region.h == 0 {
                return Err(RenderError::InvalidFrame);
            }
            let sx = region.w / logical_w;
            let sy = region.h / logical_h;
            if sx != sy || !(1..=MAX_RENDER_SCALE).contains(&sx) {
                return Err(RenderError::InvalidFrame);
            }
            let caps = self.executor.caps();
            let min_mask = align_up(sx, caps.mask_row_align.max(1))
                .checked_mul(sx)
                .ok_or(RenderError::Unsupported)?;
            if caps.tile_pixels < sx * sx
                || (caps.a8_blend && caps.mask_bytes < min_mask)
                || caps.coordinate_limit < sx
            {
                return Err(RenderError::Unsupported);
            }
            sx
        };
        let width = logical_w
            .checked_mul(scale)
            .ok_or(RenderError::InvalidFrame)?;
        let height = logical_h
            .checked_mul(scale)
            .ok_or(RenderError::InvalidFrame)?;
        if width == 0
            || height == 0
            || logical_w as f32 != viewport_w
            || logical_h as f32 != viewport_h
            || region.x.checked_add(region.w).is_none_or(|x1| x1 > width)
            || region.y.checked_add(region.h).is_none_or(|y1| y1 > height)
        {
            return Err(RenderError::InvalidFrame);
        }
        let surface = Clip::new(0, 0, logical_w as i32, logical_h as i32);
        self.regions.clear();
        self.stats = RenderStats::default();
        for damage in damage {
            let damage = Rect {
                x: damage.x,
                y: damage.y,
                w: damage.width,
                h: damage.height,
            }
            .intersect(region);
            if damage.is_empty() {
                continue;
            }
            self.regions
                .push(covering_clip(damage, scale).intersect(surface));
            self.stats.damage_regions += 1;
            self.stats.damage_pixels = self.stats.damage_pixels.saturating_add(damage.area());
        }
        if self.regions.is_empty() {
            return Ok(false);
        }
        plan::build(
            res,
            &mut self.textures,
            &self.executor.caps(),
            words,
            surface,
            &mut self.plan,
        )
        .ok_or(RenderError::InvalidFrame)?;
        plan::cut_covered(res, &self.textures, words, &mut self.plan);
        self.executor
            .begin(target.handle, width, height)
            .map_err(|error| match error {
                ExecError::Unsupported => RenderError::InvalidFrame,
                ExecError::Failed => RenderError::Failed,
            })?;
        let mut context = Context::new(
            &mut self.executor,
            &mut self.textures,
            res,
            scale,
            surface,
            id,
            &mut self.stats,
            &mut self.fallback,
            &mut self.mask_index,
        );
        for &region in &self.regions {
            context
                .emit_region(words, &self.plan, region)
                .ok_or(RenderError::Failed)?;
        }
        Ok(context.borrowed_used)
    }

    /// [`Renderer::render`] over borrowed DrawList words, used by the C ABI and
    /// host tests.
    pub fn render_parts(
        &mut self,
        words: &[u32],
        res: &dyn RenderResources,
        damage: &[Region],
        target: &DeviceTarget,
    ) -> Result<Submission, RenderError> {
        let id = self.next;
        self.next = id.checked_add(1).ok_or(RenderError::Failed)?;
        self.pending
            .try_reserve(1)
            .map_err(|_| RenderError::Failed)?;
        self.complete();
        match self.render_frame(words, res, damage, target, id) {
            Ok(synchronous) => {
                let completion = if synchronous {
                    Some(self.executor.end().map_err(|_| RenderError::Failed))
                } else if self.regions.is_empty() {
                    Some(Ok(()))
                } else {
                    if self.executor.flush().is_err() {
                        let _ = self.executor.end();
                        self.textures.retire(&mut self.executor, id);
                        return Err(RenderError::Failed);
                    }
                    self.in_flight = Some(id);
                    None
                };
                self.pending.push(Pending { id, completion });
                Ok(Submission {
                    owner: self.owner,
                    id,
                })
            }
            Err(error) => {
                let _ = self.executor.end();
                self.textures.retire(&mut self.executor, id);
                Err(error)
            }
        }
    }
}

impl<E: Executor> Renderer for HpmGpuRenderer<E> {
    type Submission = Submission;

    fn descriptor(&self) -> RendererDescriptor {
        RendererDescriptor::new(
            &[PixelFormat::Rgb565],
            TargetOwnership::DeviceOwned,
            Synchronization::Deferred,
            spec::DRAW_LIST_VERSION,
            false,
        )
        .unwrap()
    }

    fn render(&mut self, frame: &mut FrameInput<'_>) -> Result<Submission, RenderError> {
        let Target::DeviceOwned(target) = &frame.target else {
            return Err(RenderError::Unsupported);
        };
        self.render_parts(&frame.list.words, frame.resources, frame.damage, target)
    }

    fn wait(&mut self, submission: &Submission) -> Result<(), RenderError> {
        if submission.owner != self.owner {
            return Err(RenderError::InvalidFrame);
        }
        if self.in_flight == Some(submission.id) {
            self.complete();
        }
        self.pending
            .iter()
            .find(|pending| pending.id == submission.id)
            .and_then(|pending| pending.completion)
            .unwrap_or(Err(RenderError::InvalidFrame))
    }

    fn retire(&mut self, submission: Submission) {
        if submission.owner != self.owner {
            return;
        }
        let Some(index) = self
            .pending
            .iter()
            .position(|pending| pending.id == submission.id)
        else {
            return;
        };
        if self.in_flight == Some(submission.id) {
            self.complete();
        }
        self.pending.swap_remove(index);
        self.textures.retire(&mut self.executor, submission.id);
    }
}

impl<E: Executor> Drop for HpmGpuRenderer<E> {
    fn drop(&mut self) {
        self.complete();
        for pending in self.pending.drain(..) {
            self.textures.retire(&mut self.executor, pending.id);
        }
        self.textures.clear(&mut self.executor);
    }
}
