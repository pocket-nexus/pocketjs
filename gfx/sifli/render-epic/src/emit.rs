//! Turn one frame's plan into executor commands for one damage region.
//!
//! Every item is clipped to the region, checked against the executor's
//! capabilities, and either submitted as a [`Cmd`] or appended to a CPU
//! batch. Consecutive CPU items share one rasterizer dispatch into a tile.
//! The tile starts from the color known to lie there, or from a hardware copy
//! of the target the CPU waits for; hardware copies it back. A command that
//! touches the batch's pixels comes after it, so painter order holds on both
//! sides and the CPU never writes the device-owned target.

use alloc::vec::Vec;

use pocket_drivers::{RenderResources, TexView};
use pocket_raster::{
    blend_rgb565_pixel, lerp_color, pack_rgb565, render_scaled_rgb565_window_over,
};
use pocket_spec as spec;

use crate::arena::Arena;
use crate::caps::Capabilities;
use crate::cmd::{Cmd, Corners, Filter, Mirror, TexSrc, TileId, MODULATE_NONE};
use crate::cost;
use crate::cover::{self, Cover};
use crate::coverage::Scratch;
use crate::executor::Executor;
use crate::geom::{
    channels, logical_rect, pack_wh, pack_xy, physical_rect, Clip, Frame, Point, Rect,
};
use crate::ground::Ground;
use crate::ground::Part;
use crate::image::{rect_op, RECT_WORDS};
use crate::mesh::TEX_TRI_WORDS;
use crate::plan::{PlanItem, TEX_QUAD_WORDS};
use crate::quad::{axis_aligned_rect, texture_source_rect};
use crate::renderer::RenderStats;
use crate::textures::{Resolved, Textures};

/// RGB565 tiles the emitter alternates between for CPU fallback.
const CPU_TILES: usize = 2;

/// Physical pixels of the smallest translucent fill worth splitting by the
/// colors below, and the engine cycles every added command has to save: the
/// CPU spends about as many on it.
const SPLIT_PIXELS: u32 = 1500;
const SPLIT_CYCLES: u32 = 3000;

/// Physical pixels per axis of the largest image or gradient placed under a
/// clip.
const MAX_FRAME: u32 = i16::MAX as u32;

/// Physical pixels of the smallest fill or gradient that later items cut.
const CUT_PIXELS: u32 = 600;

/// Physical pixels of a fill or gradient that any later item may cut. The
/// others are shadows and borders, and the face of their card is one of the
/// next [`NEAR_COVERS`] covers.
const BACKGROUND_PIXELS: u32 = 8000;
const NEAR_COVERS: usize = 12;

/// Per-frame state shared by every region.
pub(crate) struct Context<'r, E: Executor> {
    pub executor: &'r mut E,
    pub textures: &'r mut Textures,
    pub res: &'r dyn RenderResources,
    pub caps: Capabilities,
    pub scale: u32,
    /// The logical viewport the target stores.
    pub surface: Clip,
    pub submission: u64,
    pub stats: &'r mut RenderStats,
    pub fallback: &'r mut Vec<u32>,
    pub scratch: &'r mut Scratch,
    pub arena: Arena,
    /// Commands submitted since `begin`, and how many of them are known to
    /// be complete.
    pub submitted: u32,
    pub completed: u32,
    /// Logical union of every op in the pending CPU batch.
    pub cpu_bounds: Clip,
    tile: usize,
    /// Commands submitted up to the last one that reads each tile.
    tile_readers: [u32; CPU_TILES],
    /// Items that hide what is drawn before them, in painter order, and the
    /// first one after the current item.
    pub covers: &'r [Cover],
    next_cover: usize,
    /// What the submitted commands leave in the region.
    pub ground: &'r mut Ground,
    /// A submitted command reads a portable registration.
    pub portable_used: bool,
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
        scratch: &'r mut Scratch,
        ground: &'r mut Ground,
        covers: &'r [Cover],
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
            scratch,
            arena: Arena::new(caps.mask_bytes),
            submitted: 0,
            completed: 0,
            cpu_bounds: Clip::empty(),
            tile: 0,
            tile_readers: [0; CPU_TILES],
            ground,
            covers,
            next_cover: 0,
            portable_used: false,
        }
    }

    /// The physical pixels of `clip` on the target.
    pub(crate) fn local(&self, clip: Clip) -> Rect {
        physical_rect(clip.intersect(self.surface), self.scale)
    }

    /// Hand one command to the executor.
    fn run(&mut self, cmd: Cmd) -> Option<()> {
        self.executor.submit(&[cmd]).ok()?;
        self.submitted += 1;
        Some(())
    }

    /// Complete the first `commands` commands of the frame.
    pub(crate) fn wait(&mut self, commands: u32) -> Option<()> {
        if commands > self.completed {
            self.executor.wait(commands).ok()?;
            self.stats.fences += 1;
            self.completed = commands;
        }
        Some(())
    }

    /// The RGB565 value every pixel of `rect` holds once the commands so far
    /// and the pending CPU batch are done.
    pub(crate) fn known(&self, rect: Rect) -> Option<u16> {
        if self.pending_touches(rect) {
            return None;
        }
        self.ground.find(rect)
    }

    fn pending_touches(&self, rect: Rect) -> bool {
        !self.fallback.is_empty() && self.local(self.cpu_bounds).touches(rect)
    }

    /// Whether an operation on `logical` belongs into the pending CPU batch:
    /// it is smaller than `threshold` and its pixels cost the batch less than
    /// a command.
    pub(crate) fn joins_batch(&self, logical: Clip, threshold: u32) -> bool {
        if self.fallback.is_empty() || self.local(logical).area() >= threshold {
            return false;
        }
        let batch = self.local(self.cpu_bounds).area();
        let joined = self.local(self.cpu_bounds.union(logical)).area();
        cost::batch(joined) < cost::batch(batch) + cost::COMMAND
    }

    /// Append one DrawList op to the pending CPU batch under `clip`.
    fn push_cpu(&mut self, op: &[u32], clip: Clip) -> Option<()> {
        if clip.is_empty() {
            return Some(());
        }
        if !self.fallback.is_empty() {
            let area = |clip| cost::batch(self.local(clip).area());
            if area(self.cpu_bounds.union(clip)) > area(self.cpu_bounds) + area(clip) {
                self.flush_cpu()?;
            }
        }
        self.fallback.push(spec::draw_op::SCISSOR);
        self.fallback.push(pack_xy(clip.x0, clip.y0));
        self.fallback
            .push(pack_wh(clip.x1 - clip.x0, clip.y1 - clip.y0));
        self.fallback.extend_from_slice(op);
        self.fallback.push(spec::draw_op::SCISSOR_POP);
        self.cpu_bounds = self.cpu_bounds.union(clip);
        self.stats.software_ops += 1;
        self.stats.software_words += op.len() as u32;
        Some(())
    }

    /// Render the pending CPU batch in tiles: put what the target holds into
    /// a tile, rasterize over it, copy it back.
    fn flush_cpu(&mut self) -> Option<()> {
        if self.fallback.is_empty() {
            return Some(());
        }
        let bounds = self.cpu_bounds.intersect(self.surface);
        let scale = self.scale;
        let capacity = self.caps.tile_pixels;
        let limit = self.caps.coordinate_limit;
        let mut visit = |band: Clip| -> Option<()> {
            let local = self.local(band);
            let pixels = local.area() as usize;
            let index = self.tile;
            let tile = TileId(index as u8);
            self.tile = (index + 1) % CPU_TILES;
            let ground = self.ground.find(local);
            if ground.is_some() {
                self.wait(self.tile_readers[index])?;
            } else {
                self.run(Cmd::TileOut { tile, src: local })?;
                self.wait(self.submitted)?;
            }
            let plane = self.executor.tile_mut(tile).get_mut(..pixels)?;
            if let Some(value) = ground {
                plane.fill(value);
            }
            render_scaled_rgb565_window_over(self.res, self.fallback, plane, scale, band);
            self.run(Cmd::TileIn { tile, dst: local })?;
            self.tile_readers[index] = self.submitted;
            self.stats.cpu_tiles += 1;
            self.stats.cpu_tile_pixels += local.area();
            Some(())
        };
        for_each_band(bounds, scale, Some(capacity), limit, &mut visit)?;
        self.ground.record(self.local(bounds), None);
        self.fallback.clear();
        self.cpu_bounds = Clip::empty();
        Some(())
    }

    /// Submit a command that writes inside `area`. A pending CPU batch that
    /// draws there comes first.
    pub(crate) fn submit(&mut self, cmd: Cmd, area: Rect) -> Option<()> {
        if self.pending_touches(area) {
            self.flush_cpu()?;
        }
        self.run(cmd)
    }

    /// Whether `item`, whose bounds hold the whole region, leaves nothing
    /// visible below it.
    fn hides(&self, words: &[u32], item: &PlanItem) -> bool {
        match *item {
            PlanItem::Rect { color, .. } => color >> 24 == 255,
            PlanItem::Gradient { from, to, .. } => (from & to) >> 24 == 255,
            PlanItem::TexQuad { at, handle, .. } => {
                words[at + 8] >> 24 == 255 && self.textures.opaque(self.res, handle)
            }
            _ => false,
        }
    }

    /// Emit every plan item that touches `region`, then the CPU batch. What
    /// an opaque item hides is not drawn. `bounds` holds the logical pixels
    /// of each item.
    pub(crate) fn emit_region(
        &mut self,
        words: &[u32],
        plan: &[PlanItem],
        bounds: &[Clip],
        region: Clip,
    ) -> Option<()> {
        self.ground.clear();
        let holds = |bounds: &Clip| {
            bounds.x0 <= region.x0
                && bounds.y0 <= region.y0
                && bounds.x1 >= region.x1
                && bounds.y1 >= region.y1
        };
        let first = (0..plan.len())
            .rev()
            .find(|&index| holds(&bounds[index]) && self.hides(words, &plan[index]));
        self.next_cover = 0;
        if first.is_none() {
            self.rect(region, 0xff00_0000)?;
        }
        let first = first.unwrap_or(0);
        for (index, (item, bounds)) in plan.iter().zip(bounds).enumerate().skip(first) {
            while self
                .covers
                .get(self.next_cover)
                .is_some_and(|cover| cover.index <= index)
            {
                self.next_cover += 1;
            }
            let bounds = bounds.intersect(region);
            if !bounds.is_empty() {
                self.item(words, item, bounds, region)?;
            }
        }
        self.flush_cpu()
    }

    /// Emit the part of one item inside `bounds`, its pixels in the region.
    fn item(&mut self, words: &[u32], item: &PlanItem, bounds: Clip, region: Clip) -> Option<()> {
        match *item {
            PlanItem::Rect { color, .. } => self.rect(bounds, color)?,
            PlanItem::Rects {
                at, count, clip, ..
            } => {
                let ops = &words[at..at + count * RECT_WORDS];
                self.rects(ops, bounds, clip.intersect(region))?;
            }
            PlanItem::Gradient {
                at,
                original,
                from,
                to,
                direction,
                ..
            } => {
                if !self.gradient(original, bounds, from, to, direction)? {
                    self.push_cpu(&words[at..at + 6], bounds)?;
                }
            }
            PlanItem::Glyphs {
                at,
                len,
                slot,
                color,
                ..
            } => {
                let op = &words[at..at + len];
                if !self.glyphs(op, bounds, slot, color)? {
                    self.push_cpu(op, bounds)?;
                }
            }
            PlanItem::AlphaQuads {
                at,
                count,
                handle,
                modulate,
                clip,
                ..
            } => {
                let clip = clip.intersect(region);
                let ops = &words[at..at + count * TEX_QUAD_WORDS];
                if !self.alpha_quads(ops, handle, modulate, bounds, clip)? {
                    for op in ops.as_chunks::<TEX_QUAD_WORDS>().0 {
                        self.push_cpu(op, logical_rect(op[2], op[3]).intersect(clip))?;
                    }
                }
            }
            PlanItem::TexQuad { at, handle, .. } => {
                let op = &words[at..at + TEX_QUAD_WORDS];
                if !self.tex_quad(op, handle, bounds)? {
                    self.push_cpu(op, bounds)?;
                }
            }
            PlanItem::TriPair {
                at, quad, color, ..
            } => {
                if !self.tri_pair(quad, color, bounds)? {
                    self.push_cpu(&words[at..at + 7], bounds)?;
                    self.push_cpu(&words[at + 7..at + 14], bounds)?;
                }
            }
            PlanItem::TexMesh {
                at,
                count,
                handle,
                modulate,
                source_rect,
                quad,
                ..
            } => {
                if !self.tex_mesh(handle, modulate, source_rect, quad, bounds)? {
                    let ops = &words[at..at + count * TEX_TRI_WORDS];
                    for op in ops.as_chunks::<TEX_TRI_WORDS>().0 {
                        self.push_cpu(op, bounds)?;
                    }
                }
            }
            PlanItem::Cpu { at, len, .. } => self.push_cpu(&words[at..at + len], bounds)?,
        }
        Some(())
    }

    /// The parts of `logical` that later items leave visible, where cutting
    /// the rest out pays. `cost` is the price of one command.
    fn visible(&mut self, logical: Clip, cost: impl Fn(Rect) -> u32) -> Vec<Clip> {
        let mut parts = core::mem::take(&mut self.scratch.parts);
        let nearby = match self.local(logical).area() {
            0..CUT_PIXELS => 0,
            CUT_PIXELS..BACKGROUND_PIXELS => NEAR_COVERS,
            _ => usize::MAX,
        };
        let covers = self.covers[self.next_cover..].iter().take(nearby);
        cover::cut(logical, covers, |part| cost(self.local(part)), &mut parts);
        parts
    }

    fn rect(&mut self, logical: Clip, color: u32) -> Option<()> {
        if color >> 24 == 0 {
            return Some(());
        }
        let opaque = color >> 24 == 255;
        let parts = self.visible(logical, |part| cost::fill(part, opaque));
        if opaque && parts.len() > 1 {
            // Later items hide what is cut out: whatever is drawn there until
            // then may count on this color.
            let (r, g, b, _) = channels(color);
            self.ground
                .record(self.local(logical), Some(pack_rgb565(r, g, b)));
        }
        for &part in &parts {
            self.solid(part, color)?;
        }
        self.scratch.parts = parts;
        Some(())
    }

    /// Draw one color over all of `logical`.
    fn solid(&mut self, logical: Clip, mut color: u32) -> Option<()> {
        let rect = self.local(logical);
        if color >> 24 != 255 && self.caps.fill_opaque {
            // A translucent rectangle over one color leaves one color.
            if let Some(below) = self.known(rect) {
                color = blended(below, color);
            }
        }
        let (r, g, b, a) = channels(color);
        let rgb = [r as u8, g as u8, b as u8];
        let opaque = a == 255;
        let (hardware, threshold) = if opaque {
            (self.caps.fill_opaque, self.caps.thresholds.min_fill)
        } else {
            (
                self.caps.fill_alpha || self.caps.a8_blend,
                self.caps.thresholds.min_blend,
            )
        };
        if !hardware || self.joins_batch(logical, threshold) {
            return self.push_cpu(&rect_op(logical, color), logical);
        }
        if opaque || self.caps.fill_alpha {
            return self.fill(logical, rgb, a as u8);
        }
        self.blend_solid(rect, rgb, a as u8)
    }

    /// Fill the logical `bounds`, split into pieces the executor's
    /// coordinate registers can address.
    fn fill(&mut self, bounds: Clip, color: [u8; 3], alpha: u8) -> Option<()> {
        let limit = self.caps.coordinate_limit;
        let scale = self.scale;
        let mut visit = |piece: Clip| -> Option<()> {
            let dst = self.local(piece);
            if alpha != 255 && self.fill_parts(dst, color, alpha)? {
                return Some(());
            }
            let cmd = if alpha == 255 {
                Cmd::Fill { dst, color }
            } else {
                Cmd::FillAlpha { dst, color, alpha }
            };
            self.submit(cmd, dst)?;
            self.stats.epic_fills += 1;
            let [r, g, b] = color.map(u32::from);
            let value = (alpha == 255).then(|| pack_rgb565(r, g, b));
            self.ground.record(dst, value);
            Some(())
        };
        for_each_band(bounds, scale, None, limit, &mut visit)
    }

    /// Draw a translucent `dst` that lies on several known colors as opaque
    /// fills. False when one blend costs less.
    fn fill_parts(&mut self, dst: Rect, color: [u8; 3], alpha: u8) -> Option<bool> {
        if !self.caps.fill_opaque || dst.area() < SPLIT_PIXELS || self.pending_touches(dst) {
            return Some(false);
        }
        let mut parts = core::mem::take(&mut self.scratch.shown);
        let price = |&(part, value): &Part| SPLIT_CYCLES + cost::fill(part, value.is_some());
        let pays = self.ground.parts(dst, &mut parts)
            && parts.iter().map(price).sum::<u32>() < SPLIT_CYCLES + cost::fill(dst, false);
        if pays {
            let [r, g, b] = color.map(u32::from);
            let color_word = r | g << 8 | b << 16 | (alpha as u32) << 24;
            for &(part, value) in &parts {
                let (cmd, value) = match value {
                    Some(below) => {
                        let (r, g, b, _) = channels(blended(below, color_word));
                        let color = [r as u8, g as u8, b as u8];
                        (Cmd::Fill { dst: part, color }, Some(pack_rgb565(r, g, b)))
                    }
                    None => (
                        Cmd::FillAlpha {
                            dst: part,
                            color,
                            alpha,
                        },
                        None,
                    ),
                };
                self.submit(cmd, part)?;
                self.ground.record(part, value);
                self.stats.epic_fills += 1;
            }
        }
        self.scratch.shown = parts;
        Some(pays)
    }

    /// True when a physical rectangle fits the executor's coordinate
    /// registers.
    fn addressable(&self, rect: Rect) -> bool {
        rect.w <= self.caps.coordinate_limit && rect.h <= self.caps.coordinate_limit
    }

    /// Where the complete rectangle `original` lies on the target. `None`
    /// when the executor cannot place it and draw a part: without `anywhere`
    /// it must lie inside the target and the coordinate registers.
    fn frame(&self, original: Clip, anywhere: bool) -> Option<Frame> {
        let scale = self.scale;
        let frame = Frame {
            x: (original.x0 - self.surface.x0) * scale as i32,
            y: (original.y0 - self.surface.y0) * scale as i32,
            w: (original.x1 - original.x0) as u32 * scale,
            h: (original.y1 - original.y0) as u32 * scale,
        };
        let fits = if anywhere {
            frame.w <= MAX_FRAME && frame.h <= MAX_FRAME
        } else {
            original.intersect(self.surface) == original && self.addressable(self.local(original))
        };
        fits.then_some(frame)
    }

    fn gradient(
        &mut self,
        original: Clip,
        logical: Clip,
        from: u32,
        to: u32,
        direction: u32,
    ) -> Option<bool> {
        if (from | to) >> 24 == 0 {
            return Some(true);
        }
        let opaque = (from & to) >> 24 == 255;
        let clips = self.caps.gradient_clip;
        // An executor that restarts a gradient at a damage or scissor edge
        // changes its phase, so clipped ones stay on the exact software path.
        if !self.caps.gradient || (!clips && (logical != original || !opaque)) {
            return Some(false);
        }
        // A direction outside `GradDir` stays on the software path.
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
        if opaque && self.gradient_fills(original, logical, from, to, direction)? {
            return Some(true);
        }
        let Some(dst) = self.frame(original, clips) else {
            return Some(false);
        };
        if self.joins_batch(logical, self.caps.thresholds.min_gradient) {
            return Some(false);
        }
        let shared = pocket_render::gradient_corners(from, to, direction);
        let corners = Corners {
            top_left: shared.top_left,
            top_right: shared.top_right,
            bottom_left: shared.bottom_left,
            bottom_right: shared.bottom_right,
        };
        let command = |clip, under| Cmd::Gradient {
            dst,
            clip,
            corners,
            under,
        };
        if !clips {
            self.draw_clipped(logical, opaque, command)?;
        } else {
            let parts = self.visible(logical, |part| cost::gradient(part, opaque));
            for &part in &parts {
                self.draw_clipped(part, opaque, command)?;
            }
            self.scratch.parts = parts;
        }
        self.stats.epic_gradients += 1;
        Some(true)
    }

    /// Draw a shallow opaque gradient as solid fills: RGB565 leaves it a few
    /// wide bands of one color each. False when the gradient command costs
    /// less, or when a band can begin inside a logical pixel.
    fn gradient_fills(
        &mut self,
        original: Clip,
        logical: Clip,
        from: u32,
        to: u32,
        direction: u32,
    ) -> Option<bool> {
        let packed = |color| {
            let (r, g, b, _) = channels(color);
            pack_rgb565(r, g, b)
        };
        let steps = |shift: u32, mask: u32| {
            let channel = |color| packed(color) as u32 >> shift & mask;
            channel(from).abs_diff(channel(to))
        };
        let steps = steps(11, 31) + steps(5, 63) + steps(0, 31);
        let rect = self.local(logical);
        if self.scale != 1
            || !self.caps.fill_opaque
            || cost::fill(rect, true) + steps * cost::COMMAND > cost::gradient(rect, true)
        {
            return Some(false);
        }
        let along = |a: spec::GradDir, b: spec::GradDir| [a as u32, b as u32].contains(&direction);
        let rows = along(spec::GradDir::ToBottom, spec::GradDir::ToTop);
        let reversed = along(spec::GradDir::ToTop, spec::GradDir::ToLeft);
        let (from, to) = if reversed { (to, from) } else { (from, to) };
        let (origin, length, mut start, end) = if rows {
            let length = original.y1 - original.y0;
            (original.y0, length, logical.y0, logical.y1)
        } else {
            let length = original.x1 - original.x0;
            (original.x0, length, logical.x0, logical.x1)
        };
        // The rasterizer's color of a row or column.
        let step = 1.0 / length as f32;
        let color = |at: i32| lerp_color(from, to, ((at - origin) as f32 + 0.5) * step);
        while start < end {
            let first = color(start);
            // Each channel only rises or only falls, so a color that ended
            // does not return: search for the end of the band.
            let (mut same, mut next) = (start, end);
            while same + 1 < next {
                let middle = (same + next) / 2;
                if packed(color(middle)) == packed(first) {
                    same = middle;
                } else {
                    next = middle;
                }
            }
            let band = if rows {
                Clip::new(logical.x0, start, logical.x1, next)
            } else {
                Clip::new(start, logical.y0, next, logical.y1)
            };
            self.rect(band, first)?;
            start = next;
        }
        Some(true)
    }

    /// Submit a command that draws one image or gradient inside `logical`,
    /// once for every piece the executor's coordinate registers can address.
    /// `command` gets the piece and the color it lies on; an `opaque` one
    /// needs no color.
    fn draw_clipped(
        &mut self,
        logical: Clip,
        opaque: bool,
        command: impl Fn(Rect, Option<u16>) -> Cmd,
    ) -> Option<()> {
        let limit = self.caps.coordinate_limit;
        let scale = self.scale;
        let mut visit = |piece: Clip| -> Option<()> {
            let clip = self.local(piece);
            let under = if opaque { None } else { self.known(clip) };
            self.submit(command(clip, under), clip)
        };
        for_each_band(logical, scale, None, limit, &mut visit)?;
        self.ground.record(self.local(logical), None);
        Some(())
    }

    fn tex_quad(&mut self, op: &[u32], handle: i32, logical: Clip) -> Option<bool> {
        let res = self.res;
        let Some(view) = res.texture(handle) else {
            return Some(false);
        };
        let modulate = op[8];
        if modulate >> 24 == 0 {
            return Some(true);
        }
        if self.joins_batch(logical, self.caps.thresholds.min_blit) {
            return Some(false);
        }
        // Damage and scissors restrict writes, not the sampling transform.
        // Preserve the original source/destination when the executor can place
        // it; clipping a scaled quad's UVs can create fractional texel edges
        // even though the complete quad is a valid hardware blit.
        let original = logical_rect(op[2], op[3]);
        let anywhere = self.caps.blit_offscreen;
        let clip = self.local(logical);
        let full = self
            .frame(original, anywhere)
            .filter(|_| anywhere || self.addressable(clip))
            .and_then(|frame| Some((texture_source_rect(&view, op, original)?, frame)));
        // A larger or off-screen quad may still have an exact integral crop.
        // Never round fractional UVs merely to make a blit fit.
        let Some(((src_rect, mirror_x, mirror_y), dst)) = full.or_else(|| {
            let source = texture_source_rect(&view, op, logical)?;
            self.addressable(clip).then_some((source, clip.into()))
        }) else {
            return Some(false);
        };
        let Some((src, src_rect)) =
            self.blit_source(handle, &view, src_rect, modulate, false, mirror_y)?
        else {
            return Some(false);
        };
        let opaque = modulate >> 24 == 255 && self.textures.opaque(res, handle);
        self.draw_clipped(logical, opaque, |clip, under| Cmd::Blit {
            src,
            src_rect,
            dst,
            clip,
            mirror: Mirror {
                x: mirror_x,
                y: mirror_y,
            },
            modulate,
            filter: filter(&view),
            under,
        })?;
        self.stats.epic_copies += 1;
        Some(true)
    }

    /// The registration a blit of `src_rect` of `handle` reads, and where the
    /// rectangle lies in it. `Some(None)` keeps the operation on the CPU: no
    /// hardware path for its tint, mirroring or layout. `None` is a failed
    /// registration.
    fn blit_source(
        &mut self,
        handle: i32,
        view: &TexView<'_>,
        src_rect: Rect,
        modulate: u32,
        quad: bool,
        mirror_y: bool,
    ) -> Option<Option<(TexSrc, Rect)>> {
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
        let Some(Resolved {
            id,
            portable,
            mirror_y: mirrors,
            strip_width,
        }) = resolved
        else {
            return Some(None);
        };
        let strip = src_rect.x / strip_width;
        let x = src_rect.x % strip_width;
        if (mirror_y && !mirrors) || x + src_rect.w > strip_width {
            return Some(None);
        }
        self.portable_used |= portable;
        let y = src_rect.y + strip * view.h;
        Some(Some((TexSrc::Texture { id }, Rect { x, y, ..src_rect })))
    }

    fn tri_pair(&mut self, quad: [Point; 4], color: u32, bounds: Clip) -> Option<bool> {
        if self.joins_batch(bounds, self.caps.thresholds.min_fill) {
            return Some(false);
        }
        let (r, g, b, a) = channels(color);
        if a == 0 {
            return Some(true);
        }
        let clip = self.local(bounds);
        let quad = self.physical_quad(quad);
        if !self.caps.blit_quad_solid {
            if !self.caps.a8_blend || self.joins_batch(bounds, self.caps.thresholds.min_blend) {
                return Some(false);
            }
            self.blend_quad(quad, clip, [r as u8, g as u8, b as u8], a as u8)?;
            return Some(true);
        }
        if !self.addressable(clip) {
            return Some(false);
        }
        self.draw_clipped(bounds, false, |clip, under| Cmd::BlitQuad {
            src: TexSrc::Solid { abgr: color },
            src_rect: Rect {
                x: 0,
                y: 0,
                w: 1,
                h: 1,
            },
            quad,
            clip,
            modulate: MODULATE_NONE,
            filter: Filter::Nearest,
            under,
        })?;
        self.stats.epic_copies += 1;
        Some(true)
    }

    fn tex_mesh(
        &mut self,
        handle: i32,
        modulate: u32,
        src_rect: Rect,
        quad: [Point; 4],
        bounds: Clip,
    ) -> Option<bool> {
        if self.joins_batch(bounds, self.caps.thresholds.min_blit) {
            return Some(false);
        }
        if modulate >> 24 == 0 {
            return Some(true);
        }
        let res = self.res;
        let Some(view) = res.texture(handle) else {
            return Some(false);
        };
        let clip = self.local(bounds);
        let anywhere = self.caps.blit_offscreen;
        let filter = filter(&view);
        let upright = axis_aligned_rect(quad)
            .and_then(|original| self.frame(original, anywhere))
            .filter(|_| anywhere || self.addressable(clip));
        if let Some(dst) = upright {
            if let Some((src, src_rect)) =
                self.blit_source(handle, &view, src_rect, modulate, false, false)?
            {
                let opaque = modulate >> 24 == 255 && self.textures.opaque(res, handle);
                self.draw_clipped(bounds, opaque, |clip, under| Cmd::Blit {
                    src,
                    src_rect,
                    dst,
                    clip,
                    mirror: Mirror::default(),
                    modulate,
                    filter,
                    under,
                })?;
                self.stats.epic_copies += 1;
                return Some(true);
            }
        }
        if !self.addressable(clip) {
            return Some(false);
        }
        let quad = self.physical_quad(quad);
        if !self.caps.blit_quad && self.caps.blit_rotate {
            let Some((src, src_rect)) =
                self.blit_source(handle, &view, src_rect, modulate, false, false)?
            else {
                return Some(false);
            };
            let rotate = |clip, under| Cmd::BlitRotate {
                src,
                src_rect,
                quad,
                clip,
                modulate,
                filter,
                under,
            };
            if !self.executor.can_blit_rotate(&rotate(clip, None)) {
                return Some(false);
            }
            self.draw_clipped(bounds, false, rotate)?;
            self.stats.epic_copies += 1;
            return Some(true);
        }
        let Some((src, src_rect)) =
            self.blit_source(handle, &view, src_rect, modulate, true, false)?
        else {
            return Some(false);
        };
        self.draw_clipped(bounds, false, |clip, under| Cmd::BlitQuad {
            src,
            src_rect,
            quad,
            clip,
            modulate,
            filter,
            under,
        })?;
        self.stats.epic_copies += 1;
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

/// The opaque color `color` leaves on pixels that hold `below`. Its channels
/// repeat their upper bits, as the engine expands RGB565.
fn blended(mut below: u16, color: u32) -> u32 {
    let (r, g, b, a) = channels(color);
    blend_rgb565_pixel(&mut below, r, g, b, a);
    let below = below as u32;
    let (r, g, b) = (below >> 11, below >> 5 & 63, below & 31);
    (r << 3 | r >> 2) | (g << 2 | g >> 4) << 8 | (b << 3 | b >> 2) << 16 | 0xff00_0000
}

/// Visit logical sub-rectangles of `bounds` whose physical area at `scale`
/// fits `capacity` pixels (`None` capacity = unlimited): full-width row
/// bands when a row fits, otherwise single rows split into column chunks.
/// Fails when one logical pixel exceeds the capacity.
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
    // Logical pixels per axis that keep one band under the executor's
    // coordinate registers.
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

fn filter(view: &TexView<'_>) -> Filter {
    if view.linear {
        Filter::Linear
    } else {
        Filter::Nearest
    }
}
