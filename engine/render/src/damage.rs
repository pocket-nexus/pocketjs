//! Backend-independent DrawList damage tracking.
//!
//! A [`DamageTracker`] snapshots the DrawList whose pixels currently live in
//! one persistent render target. On the next frame it compares operations in
//! order, adds both the old and new conservative bounds for changed
//! operations, and returns a small set of disjoint rectangles. Backends must
//! clear each returned rectangle and replay the complete current DrawList
//! clipped to that rectangle so painter order and translucent overlays remain
//! correct.
//!
//! Keep one tracker per physical framebuffer. Core-managed texture, font and
//! style mutations are detected through [`RenderResources::raster_revision`]. Hosts must
//! still call [`DamageTracker::invalidate`] for output-affecting mutations
//! performed outside `Ui`.
//!
//! [`DamageTracker::prepare_with_motion`] also looks for content that only
//! moved. When operations repeat with every position shifted by one offset
//! and an opaque one among them covers a rectangle that nothing else
//! paints over, the plan carries a [`DamageMotion`]: the display moves those
//! retained pixels first, then the renderer repaints the remaining regions.

use pocket_drivers::RenderResources;
use alloc::vec::Vec;

use pocket_spec as spec;

mod transaction;
pub use transaction::DamageTransaction;

/// Default fixed capacity used by the generic software rasterizer.
pub const DEFAULT_DAMAGE_REGIONS: usize = 8;

/// Failure to plan damage for a persistent target.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum DamageError {
    InvalidCapacity,
    InvalidPolicy,
    InvalidTarget,
    MalformedDrawList,
}

pub use pocket_drivers::DamageRect;

/// Backend policy for promoting accumulated damage to a full redraw.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DamagePolicy {
    /// Promote when damaged area reaches this percentage of the viewport.
    /// Valid values are 1 through 100.
    pub full_redraw_percent: u8,
}

impl DamagePolicy {
    pub const fn new(full_redraw_percent: u8) -> Self {
        Self {
            full_redraw_percent,
        }
    }

    fn is_valid(self) -> bool {
        (1..=100).contains(&self.full_redraw_percent)
    }
}

impl Default for DamagePolicy {
    fn default() -> Self {
        Self::new(75)
    }
}

/// Physical target identity used to decide when retained pixels are reusable.
///
/// `signature` is backend-defined and must change when pixel format, clear
/// color, sampling contract, or any other output-affecting configuration
/// changes without changing dimensions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DamageTarget {
    pub width: u32,
    pub height: u32,
    pub scale: u32,
    pub signature: u64,
}

impl DamageTarget {
    pub const fn new(width: u32, height: u32, scale: u32, signature: u64) -> Self {
        Self {
            width,
            height,
            scale,
            signature,
        }
    }
}

/// Retained pixels a frame reuses by moving them. Every pixel of
/// `destination` equals the previous frame's pixel at `(-dx, -dy)` from it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DamageMotion {
    pub destination: DamageRect,
    pub dx: i32,
    pub dy: i32,
}

impl DamageMotion {
    /// The rectangle of the previous frame whose pixels move.
    pub fn source(&self) -> DamageRect {
        self.destination.offset(-self.dx, -self.dy)
    }
}

/// Damage decision for one frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DamagePlan<const MAX_REGIONS: usize = DEFAULT_DAMAGE_REGIONS> {
    rects: [DamageRect; MAX_REGIONS],
    len: usize,
    full_redraw: bool,
    screen: DamageRect,
    motion: Option<DamageMotion>,
}

impl<const MAX_REGIONS: usize> DamagePlan<MAX_REGIONS> {
    const fn empty(screen: DamageRect) -> Self {
        Self {
            rects: [DamageRect::empty(); MAX_REGIONS],
            len: 0,
            full_redraw: false,
            screen,
            motion: None,
        }
    }

    /// Construct a complete redraw plan for `screen`.
    pub fn full(screen: DamageRect) -> Self {
        let mut damage = Self::empty(screen);
        if MAX_REGIONS > 0 && !screen.is_empty() {
            damage.rects[0] = screen;
            damage.len = 1;
        }
        damage.full_redraw = true;
        damage
    }

    /// Disjoint logical rectangles that must be repainted.
    pub fn regions(&self) -> &[DamageRect] {
        &self.rects[..self.len]
    }

    pub fn region_count(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn area(&self) -> u64 {
        self.regions().iter().map(|rect| rect.area()).sum()
    }

    pub fn bounds(&self) -> DamageRect {
        self.regions()
            .iter()
            .copied()
            .fold(DamageRect::empty(), DamageRect::union)
    }

    pub fn is_full_redraw(&self) -> bool {
        self.full_redraw
    }

    /// Pixels to move before repainting [`regions`](Self::regions). Only
    /// [`DamageTracker::prepare_with_motion`] produces one.
    pub fn motion(&self) -> Option<DamageMotion> {
        self.motion
    }

    /// Repaint `rect` (logical pixels) as well: a region the display asks
    /// for, or a declined move's destination.
    pub fn add_region(&mut self, rect: DamageRect) {
        if self.motion.is_some() {
            self.add_apart(rect);
        } else {
            let screen = self.screen;
            self.add(rect, screen);
        }
    }

    /// `add` for a plan that moves pixels: the bounding rectangle of two
    /// regions at different edges of the moved content would repaint most of
    /// it, so a region joins another one only when their bounds hold little
    /// else, and gives up the pixels it shares with the others.
    fn add_apart(&mut self, rect: DamageRect) {
        let mut rect = rect.intersect(self.screen);
        if rect.is_empty() {
            return;
        }
        let mut index = 0usize;
        while index < self.len {
            let region = self.rects[index];
            let bounds = rect.union(region);
            let held = rect.area() + region.area() - rect.intersect(region).area();
            if rect.touches(region) && bounds.area() <= held + held / 4 {
                rect = bounds;
                self.remove(index);
                index = 0;
            } else {
                index += 1;
            }
        }
        let mut pieces = [DamageRect::empty(); MAX_PATCHES];
        pieces[0] = rect;
        let mut count = 1usize;
        for region in &self.rects[..self.len] {
            let mut at = 0usize;
            while at < count {
                if pieces[at].intersect(*region).is_empty() {
                    at += 1;
                    continue;
                }
                let split = pieces[at].subtract(*region);
                count -= 1;
                pieces[at] = pieces[count];
                for piece in split.into_iter().filter(|piece| !piece.is_empty()) {
                    if count == MAX_PATCHES {
                        let screen = self.screen;
                        return self.add(rect, screen);
                    }
                    pieces[count] = piece;
                    count += 1;
                }
            }
        }
        if self.len + count > MAX_REGIONS {
            let screen = self.screen;
            return self.add(rect, screen);
        }
        for &piece in &pieces[..count] {
            self.rects[self.len] = piece;
            self.len += 1;
        }
    }

    /// Drop the plan's move: its destination is repainted instead.
    pub fn repaint_motion(&mut self) {
        if let Some(motion) = self.motion.take() {
            self.add_region(motion.destination);
        }
    }

    /// Apply a backend-selected full-redraw threshold. A plan that moves
    /// pixels keeps them: promoting it would repaint the moved content.
    pub fn with_policy(mut self, policy: DamagePolicy) -> Result<Self, DamageError> {
        if !policy.is_valid() {
            return Err(DamageError::InvalidPolicy);
        }
        if !self.full_redraw
            && self.motion.is_none()
            && self.should_promote_to_full(self.screen, policy)
        {
            self = Self::full(self.screen);
        }
        Ok(self)
    }

    fn should_promote_to_full(&self, screen: DamageRect, policy: DamagePolicy) -> bool {
        let screen_area = screen.area();
        !self.is_empty()
            && screen_area > 0
            && self.area().saturating_mul(100)
                >= screen_area.saturating_mul(policy.full_redraw_percent as u64)
    }

    fn add(&mut self, rect: DamageRect, screen: DamageRect) {
        let mut merged = rect.intersect(screen);
        if merged.is_empty() {
            return;
        }

        // Regions never touch each other, so one that holds the rectangle is
        // the only one it touches: it becomes the latest region.
        if let Some(index) = self.regions().iter().position(|region| {
            region.x0 <= merged.x0
                && region.y0 <= merged.y0
                && region.x1 >= merged.x1
                && region.y1 >= merged.y1
        }) {
            self.rects.swap(index, self.len - 1);
            return;
        }

        let mut index = 0usize;
        while index < self.len {
            if merged.touches(self.rects[index]) {
                merged = merged.union(self.rects[index]);
                self.remove(index);
                index = 0;
            } else {
                index += 1;
            }
        }

        if self.len < MAX_REGIONS {
            self.rects[self.len] = merged;
            self.len += 1;
            return;
        }

        let mut best = 0usize;
        let mut best_inflation = u64::MAX;
        for (candidate, &existing) in self.regions().iter().enumerate() {
            let union = existing.union(merged);
            let inflation = union
                .area()
                .saturating_sub(existing.area())
                .saturating_sub(merged.area());
            if inflation < best_inflation {
                best = candidate;
                best_inflation = inflation;
            }
        }
        merged = merged.union(self.rects[best]);
        self.remove(best);
        self.add(merged, screen);
    }

    fn remove(&mut self, index: usize) {
        self.len -= 1;
        self.rects[index] = self.rects[self.len];
        self.rects[self.len] = DamageRect::empty();
    }
}

/// DrawList snapshot associated with one persistent render target.
pub struct DamageTracker<const MAX_REGIONS: usize = DEFAULT_DAMAGE_REGIONS> {
    words: Vec<u32>,
    target: DamageTarget,
    raster_revision: u64,
    resource_revision: u64,
    /// Textures `words` samples, each with the content revision it had when
    /// committed: a texture overwritten in place repaints the ops drawing it.
    textures: Vec<(i32, u64)>,
    valid: bool,
    /// Decoded operations of `words`, when `ops_valid`.
    ops: Vec<MotionOp>,
    ops_valid: bool,
    /// Identity of the list [`prepare_with_motion`](Self::prepare_with_motion)
    /// decoded last, with the target and resource revision it was decoded for,
    /// adopted by a [`commit`](Self::commit) of the same words under both
    /// without storing a duplicate DrawList buffer on the heap.
    pending_len: usize,
    pending_digest: [u32; 4],
    pending_ops: Vec<MotionOp>,
    pending_target: DamageTarget,
    pending_resource_revision: u64,
    pending: bool,
    /// Working storage of the motion planner, kept between frames.
    scratch: MotionScratch,
}

/// Buffers the motion planner refills every frame.
struct MotionScratch {
    pairs: Vec<OpPair>,
    align: AlignScratch,
    covers: Vec<(u32, DamageRect)>,
    obstacles: Vec<(u32, DamageRect)>,
}

/// 32-bit-native 128-bit DrawList digest (zero 64-bit integer multiplies on
/// 32-bit Xtensa and RISC-V).
#[inline]
fn words_digest(words: &[u32]) -> [u32; 4] {
    let mut a = 0x243f_6a88u32 ^ (words.len() as u32);
    let mut b = 0x85a3_08d3u32;
    let mut c = 0x1319_8a2eu32;
    let mut d = 0x0370_7344u32;
    let mut chunks = words.chunks_exact(4);
    for chunk in &mut chunks {
        a = a
            .wrapping_add(chunk[0].wrapping_mul(0x9e37_79b1))
            .rotate_left(13)
            .wrapping_mul(0x85eb_ca77);
        b = b
            .wrapping_add(chunk[1].wrapping_mul(0xc2b2_ae3d))
            .rotate_left(15)
            .wrapping_mul(0x27d4_eb2f);
        c = c
            .wrapping_add(chunk[2].wrapping_mul(0x1656_67b1))
            .rotate_left(17)
            .wrapping_mul(0x9e37_79b1);
        d = d
            .wrapping_add(chunk[3].wrapping_mul(0x27d4_eb2f))
            .rotate_left(19)
            .wrapping_mul(0xc2b2_ae3d);
    }
    for (lane, &w) in chunks.remainder().iter().enumerate() {
        let mixed = w.wrapping_mul(0x9e37_79b1).rotate_left(11);
        match lane {
            0 => a ^= mixed,
            1 => b ^= mixed,
            _ => c ^= mixed,
        }
    }
    a ^= a >> 15;
    b ^= b >> 16;
    c ^= c >> 13;
    d ^= d >> 16;
    [a, b, c, d]
}

/// Make `kept` equal to `words`; the first `prefix` words already are.
fn replace_from(kept: &mut Vec<u32>, words: &[u32], prefix: usize) {
    if kept.len() != words.len() {
        kept.truncate(prefix);
        kept.extend_from_slice(&words[prefix..]);
        return;
    }
    // Edits in place leave most words as they are.
    let mut at = prefix;
    while at < words.len() {
        let end = (at + 32).min(words.len());
        kept[at..end].copy_from_slice(&words[at..end]);
        at = end + common_prefix_len(&kept[end..], &words[end..]);
    }
}

#[inline]
fn trim_excess<T>(vec: &mut Vec<T>, min_keep: usize) {
    let keep = vec.len().saturating_mul(4).max(min_keep);
    if vec.capacity() > keep {
        vec.shrink_to(vec.len().saturating_mul(2).max(min_keep / 2));
    }
}

impl<const MAX_REGIONS: usize> DamageTracker<MAX_REGIONS> {
    pub const fn new() -> Self {
        Self {
            words: Vec::new(),
            target: DamageTarget::new(0, 0, 0, 0),
            raster_revision: 0,
            resource_revision: 0,
            textures: Vec::new(),
            valid: false,
            ops: Vec::new(),
            ops_valid: false,
            pending_len: 0,
            pending_digest: [0; 4],
            pending_ops: Vec::new(),
            pending_target: DamageTarget::new(0, 0, 0, 0),
            pending_resource_revision: 0,
            pending: false,
            scratch: MotionScratch {
                pairs: Vec::new(),
                align: AlignScratch::new(),
                covers: Vec::new(),
                obstacles: Vec::new(),
            },
        }
    }

    /// Force the next frame to repaint the complete target.
    pub fn invalidate(&mut self) {
        self.valid = false;
        self.pending = false;
        self.pending_ops.clear();
    }

    /// Compute damage without modifying the stored snapshot.
    ///
    /// Call [`commit`](Self::commit) only after the returned regions have
    /// successfully been rendered.
    pub fn prepare(
        &self,
        ui: &impl RenderResources,
        words: &[u32],
        target: DamageTarget,
    ) -> Result<DamagePlan<MAX_REGIONS>, DamageError> {
        if MAX_REGIONS == 0 {
            return Err(DamageError::InvalidCapacity);
        }
        if target.scale == 0 {
            return Err(DamageError::InvalidTarget);
        }
        let screen = target_screen(ui, target)?;
        let Some(updated) = self.updated_textures(ui, target) else {
            validate_draw_list(words, screen)?;
            return Ok(DamagePlan::full(screen));
        };
        let mut damage = draw_list_damage(ui, &self.words, words, screen)?;
        if !updated.is_empty() {
            for op in crate::DrawOps::new(words, screen) {
                let op = op.map_err(|_| DamageError::MalformedDrawList)?;
                if sampled_texture(op.opcode, op.words).is_some_and(|handle| updated.contains(&handle)) {
                    damage.add(op_bounds(ui, &op), screen);
                }
            }
        }
        Ok(damage)
    }

    /// Handles of committed textures whose pixels were overwritten in place
    /// since the commit, or None when the target must be repainted whole:
    /// no valid snapshot, another target, other resources changed, or a
    /// texture revision the resources do not report.
    fn updated_textures(&self, ui: &impl RenderResources, target: DamageTarget) -> Option<Vec<i32>> {
        if !self.valid || self.target != target || self.resource_revision != ui.resource_revision() {
            return None;
        }
        let mut updated = Vec::new();
        if self.raster_revision != ui.raster_revision() {
            for &(handle, revision) in &self.textures {
                if ui.texture_revision(handle)? != revision {
                    updated.push(handle);
                }
            }
        }
        Some(updated)
    }

    /// [`prepare`](Self::prepare) that may also return a [`DamageMotion`].
    /// The caller must move the motion's pixels before repainting regions.
    /// The snapshot is unchanged; the decoded list is kept for the
    /// [`commit`](Self::commit) that records it.
    pub fn prepare_with_motion(
        &mut self,
        ui: &impl RenderResources,
        words: &[u32],
        target: DamageTarget,
    ) -> Result<DamagePlan<MAX_REGIONS>, DamageError> {
        // An older decoded list is never committed after this call, including
        // when it returns early.
        self.pending = false;
        if MAX_REGIONS == 0 {
            return Err(DamageError::InvalidCapacity);
        }
        if target.scale == 0 {
            return Err(DamageError::InvalidTarget);
        }
        let screen = target_screen(ui, target)?;
        let updated = self.updated_textures(ui, target);
        let full = updated.is_none();
        let updated = updated.unwrap_or_default();
        if !full && updated.is_empty() && same_list(&self.words, words) {
            return Ok(DamagePlan::empty(screen));
        }
        decode_ops_into(ui, words, screen, &mut self.pending_ops)?;
        let plan = if full {
            DamagePlan::full(screen)
        } else {
            if !self.ops_valid {
                decode_ops_into(ui, &self.words, screen, &mut self.ops)?;
                self.ops_valid = true;
            }
            let mut plan = motion_damage(
                &self.words,
                &self.ops,
                words,
                &self.pending_ops,
                screen,
                &mut self.scratch,
            );
            if !updated.is_empty() {
                for op in &self.pending_ops {
                    let slice = &words[op.range()];
                    if sampled_texture(slice[0], slice)
                        .is_some_and(|handle| updated.contains(&handle))
                    {
                        plan.add(op.bounds(), screen);
                    }
                }
            }
            plan
        };
        self.pending_len = words.len();
        self.pending_digest = words_digest(words);
        self.pending_target = target;
        self.pending_resource_revision = ui.resource_revision();
        self.pending = true;
        Ok(plan)
    }

    /// Record the DrawList after its [`DamagePlan`] has been rendered.
    pub fn commit(&mut self, ui: &impl RenderResources, words: &[u32], target: DamageTarget) {
        // The snapshot already holds this list for this target and these
        // resources, and no texture changed since: its words, decoded
        // operations and texture revisions stay as they are. A frame that
        // draws what the previous one drew ends here.
        let prefix = common_prefix_len(&self.words, words);
        let same_words = prefix == words.len() && prefix == self.words.len();
        if self.valid
            && self.target == target
            && self.resource_revision == ui.resource_revision()
            && self.raster_revision == ui.raster_revision()
            && same_words
        {
            self.pending = false;
            return;
        }
        // Decoded bounds depend on the target and on resources such as font
        // metrics as well as on the words: unchanged words decoded under
        // other resources must not be kept.
        if self.pending
            && self.pending_target == target
            && self.pending_resource_revision == ui.resource_revision()
            && self.pending_len == words.len()
            && self.pending_digest == words_digest(words)
        {
            replace_from(&mut self.words, words, prefix);
            trim_excess(&mut self.words, 64);
            core::mem::swap(&mut self.ops, &mut self.pending_ops);
            self.pending_ops.clear();
            trim_excess(&mut self.pending_ops, 32);
            trim_excess(&mut self.ops, 32);
            self.scratch.pairs.clear();
            self.scratch.covers.clear();
            self.scratch.obstacles.clear();
            trim_excess(&mut self.scratch.pairs, 32);
            self.scratch.align.trim();
            trim_excess(&mut self.scratch.covers, 16);
            trim_excess(&mut self.scratch.obstacles, 32);
            self.ops_valid = true;
        } else if !same_words
            || self.target != target
            || self.resource_revision != ui.resource_revision()
        {
            replace_from(&mut self.words, words, prefix);
            trim_excess(&mut self.words, 64);
            self.ops.clear();
            self.pending_ops.clear();
            self.ops_valid = false;
        }
        self.pending = false;
        self.target = target;
        self.raster_revision = ui.raster_revision();
        self.resource_revision = ui.resource_revision();
        self.valid = true;
        self.textures.clear();
        if target_screen(ui, target).is_err() {
            return;
        }
        let mut at = 0usize;
        let mut depth = 0usize;
        let mut last_handle: Option<i32> = None;
        let words_len = self.words.len();
        while at < words_len {
            while at + 4 <= words_len && self.words[at] == spec::draw_op::RECT {
                at += 4;
            }
            if at >= words_len {
                break;
            }
            let Ok(len) = crate::word_len(&self.words, at) else {
                break;
            };
            let op_words = &self.words[at..at + len];
            at += len;
            match op_words[0] {
                spec::draw_op::SCISSOR => {
                    if depth == crate::MAX_CLIP_DEPTH {
                        break;
                    }
                    depth += 1;
                    continue;
                }
                spec::draw_op::SCISSOR_POP => {
                    if depth == 0 {
                        break;
                    }
                    depth -= 1;
                    continue;
                }
                _ => {}
            }
            let Some(handle) = sampled_texture(op_words[0], op_words) else {
                continue;
            };
            if last_handle == Some(handle)
                || self.textures.iter().any(|&(known, _)| known == handle)
            {
                continue;
            }
            last_handle = Some(handle);
            // Resources without texture revisions report every content
            // change through resource_revision instead.
            if let Some(revision) = ui.texture_revision(handle) {
                self.textures.push((handle, revision));
            }
        }
    }
}

impl<const MAX_REGIONS: usize> Default for DamageTracker<MAX_REGIONS> {
    fn default() -> Self {
        Self::new()
    }
}

fn target_screen(
    ui: &impl RenderResources,
    target: DamageTarget,
) -> Result<DamageRect, DamageError> {
    let (viewport_width, viewport_height) = ui.viewport();
    if viewport_width <= 0.0 || viewport_height <= 0.0 {
        return Err(DamageError::InvalidTarget);
    }
    let logical_width = viewport_width as u32;
    let logical_height = viewport_height as u32;
    if logical_width
        .checked_mul(target.scale)
        .ok_or(DamageError::InvalidTarget)?
        != target.width
        || logical_height
            .checked_mul(target.scale)
            .ok_or(DamageError::InvalidTarget)?
            != target.height
    {
        return Err(DamageError::InvalidTarget);
    }
    Ok(DamageRect::new(
        0,
        0,
        logical_width as i32,
        logical_height as i32,
    ))
}

#[inline]
fn op_bounds(ui: &impl RenderResources, operation: &crate::Operation<'_>) -> DamageRect {
    let words = operation.words;
    let clip = operation.clip;
    match operation.opcode {
        spec::draw_op::RECT | spec::draw_op::GRAD_RECT => {
            logical_rect(words[1], words[2]).intersect(clip)
        }
        spec::draw_op::GLYPH_RUN => glyph_run_bounds(ui, words, clip),
        spec::draw_op::TEX_QUAD => logical_rect(words[2], words[3]).intersect(clip),
        spec::draw_op::SCISSOR => clip,
        spec::draw_op::SCISSOR_POP => DamageRect::empty(),
        spec::draw_op::TRI => triangle_bounds([words[1], words[2], words[3]], clip),
        spec::draw_op::TEX_TRI => triangle_bounds([words[2], words[5], words[8]], clip),
        // Native text has no glyph geometry here. Its current clip is a
        // conservative bound for damage tracking.
        spec::draw_op::TEXT_RUN | spec::draw_op::TEXT_RUN_XF => clip,
        _ => DamageRect::empty(),
    }
}

#[inline]
fn common_prefix_len(a: &[u32], b: &[u32]) -> usize {
    let n = a.len().min(b.len());
    let mut i = 0usize;
    while i + 8 <= n {
        let diff = (a[i] ^ b[i])
            | (a[i + 1] ^ b[i + 1])
            | (a[i + 2] ^ b[i + 2])
            | (a[i + 3] ^ b[i + 3])
            | (a[i + 4] ^ b[i + 4])
            | (a[i + 5] ^ b[i + 5])
            | (a[i + 6] ^ b[i + 6])
            | (a[i + 7] ^ b[i + 7]);
        if diff != 0 {
            break;
        }
        i += 8;
    }
    while i < n && a[i] == b[i] {
        i += 1;
    }
    i
}

/// Whether two whole lists are equal. `same_words` is for one operation.
#[inline]
fn same_list(a: &[u32], b: &[u32]) -> bool {
    a.len() == b.len() && common_prefix_len(a, b) == a.len()
}

fn draw_list_damage<const MAX_REGIONS: usize>(
    ui: &impl RenderResources,
    previous: &[u32],
    current: &[u32],
    screen: DamageRect,
) -> Result<DamagePlan<MAX_REGIONS>, DamageError> {
    let first_diff = common_prefix_len(previous, current);
    if first_diff == previous.len() && first_diff == current.len() {
        return Ok(DamagePlan::empty(screen));
    }

    let mut new = crate::DrawOps::new(current, screen);
    new.advance_to(first_diff)
        .map_err(|_| DamageError::MalformedDrawList)?;

    let mut old = new.rebind_words(previous);
    let mut damage = DamagePlan::empty(screen);
    let mut same_op_cooldown = 0usize;
    loop {
        if old.same_clip_state(&new) {
            let old_pos = old.position();
            let new_pos = new.position();
            let shared = common_prefix_len(&previous[old_pos..], &current[new_pos..]);
            if shared > 0 {
                let before_new = new.position();
                new.advance_to(new_pos + shared)
                    .map_err(|_| DamageError::MalformedDrawList)?;
                let advanced = new.position() - before_new;
                if advanced > 0 {
                    old.sync_state_from(&new, old_pos + advanced);
                    same_op_cooldown = 0;
                }
            }
            if old.position() == previous.len() && new.position() == current.len() {
                new.validate_rest()
                    .map_err(|_| DamageError::MalformedDrawList)?;
                break;
            }
            let old_pos = old.position();
            let new_pos = new.position();
            if old_pos + 4 <= previous.len()
                && new_pos + 4 <= current.len()
                && previous[old_pos] == spec::draw_op::RECT
                && current[new_pos] == spec::draw_op::RECT
                && diff_rect_stream(
                    previous,
                    current,
                    &mut old,
                    &mut new,
                    &mut damage,
                    screen,
                )
            {
                same_op_cooldown = 0;
                continue;
            }
        }
        let old_before = old.clone();
        let new_before = new.clone();
        let old_op = old
            .next()
            .transpose()
            .map_err(|_| DamageError::MalformedDrawList)?;
        let new_op = new
            .next()
            .transpose()
            .map_err(|_| DamageError::MalformedDrawList)?;
        match (old_op, new_op) {
            (None, None) => break,
            (Some(old_op), Some(new_op))
                if old_op.opcode == new_op.opcode && same_words(old_op.words, new_op.words) =>
            {
                same_op_cooldown = 0;
            }
            (Some(old_op), Some(new_op)) if old_op.opcode == new_op.opcode => {
                // Fast check: if the next pair immediately matches, this was a
                // single-op 1-for-1 edit (e.g. color or text content update).
                let next_matches = {
                    let mut op_peek = old.clone();
                    let mut np_peek = new.clone();
                    match (op_peek.next(), np_peek.next()) {
                        (None, None) => true,
                        (Some(Ok(o1)), Some(Ok(n1))) => {
                            o1.opcode == n1.opcode
                                && o1.clip == n1.clip
                                && op_peek.same_clip_state(&np_peek)
                                && same_words(o1.words, n1.words)
                        }
                        _ => false,
                    }
                };
                let resynced = if next_matches {
                    false
                } else if same_op_cooldown > 0 {
                    same_op_cooldown -= 1;
                    false
                } else {
                    let ok = try_resync_damage(
                        ui,
                        &old_before,
                        &new_before,
                        &mut old,
                        &mut new,
                        &mut damage,
                        screen,
                    )?;
                    if !ok {
                        // A 192-op lookahead already found no matching 2-op anchor;
                        // skip redundant 192-op scans across the next 128 changed
                        // same-opcode operations (overlapping the next 192-op window
                        // by 63 operations so no anchor can slip between windows).
                        same_op_cooldown = 128;
                    }
                    ok
                };
                if !resynced {
                    damage.add(op_bounds(ui, &old_op), screen);
                    damage.add(op_bounds(ui, &new_op), screen);
                }
            }
            _ => {
                same_op_cooldown = 0;
                if !try_resync_damage(
                    ui,
                    &old_before,
                    &new_before,
                    &mut old,
                    &mut new,
                    &mut damage,
                    screen,
                )? {
                    new.validate_rest()
                        .map_err(|_| DamageError::MalformedDrawList)?;
                    return Ok(DamagePlan::full(screen));
                }
            }
        }
    }
    Ok(damage)
}

/// Zero-clone, register-level differ for contiguous `draw_op::RECT` streams
/// (such as scanline arc spans) sharing a clip state. Trims unchanged trailing
/// `RECT`s from the back and performs an 8-rect micro-lookahead across
/// interleaved scanlines so unchanged opposite-side ring spans emit zero damage.
fn diff_rect_stream<const MAX_REGIONS: usize>(
    previous: &[u32],
    current: &[u32],
    old: &mut crate::DrawOps<'_>,
    new: &mut crate::DrawOps<'_>,
    damage: &mut DamagePlan<MAX_REGIONS>,
    screen: DamageRect,
) -> bool {
    let old_start = (&*old).position();
    let new_start = (&*new).position();
    let mut old_end = old_start;
    while old_end + 4 <= previous.len() && previous[old_end] == spec::draw_op::RECT {
        old_end += 4;
    }
    let mut new_end = new_start;
    while new_end + 4 <= current.len() && current[new_end] == spec::draw_op::RECT {
        new_end += 4;
    }
    // If either stream stops on a truncated trailing `RECT`, let standard
    // decoding raise `MalformedDrawList`.
    if (old_end < previous.len() && previous[old_end] == spec::draw_op::RECT)
        || (new_end < current.len() && current[new_end] == spec::draw_op::RECT)
    {
        return false;
    }

    let old_r = previous[old_start..old_end].as_chunks::<4>().0;
    let new_r = current[new_start..new_end].as_chunks::<4>().0;
    let mut o_len = old_r.len();
    let mut n_len = new_r.len();
    let mut suffix_trimmed = 0usize;
    while o_len > 0 && n_len > 0 && old_r[o_len - 1] == new_r[n_len - 1] {
        o_len -= 1;
        n_len -= 1;
        suffix_trimmed += 1;
    }
    let has_post_anchor = old_end < previous.len()
        && new_end < current.len()
        && previous[old_end] == current[new_end];
    if suffix_trimmed == 0 && !has_post_anchor && o_len != n_len {
        return false;
    }

    let clip = new.current_clip();
    let mut acc = DamageRect::empty();
    let mut push_rect = |r: DamageRect| {
        let r = r.intersect(clip);
        if r.is_empty() {
            return;
        }
        if acc.is_empty() {
            acc = r;
        } else if acc.x0 <= r.x1 && r.x0 <= acc.x1 && acc.y0 <= r.y1 && r.y0 <= acc.y1 {
            acc = DamageRect::new(
                acc.x0.min(r.x0),
                acc.y0.min(r.y0),
                acc.x1.max(r.x1),
                acc.y1.max(r.y1),
            );
        } else {
            damage.add(acc, screen);
            acc = r;
        }
    };

    // Both runs hold only RECTs, so the first word never differs.
    let same_rect = |i: usize, j: usize| {
        let (old, new) = (&old_r[i], &new_r[j]);
        old[1] == new[1] && old[2] == new[2] && old[3] == new[3]
    };
    // An unchanged rectangle followed by another one, or ending both runs.
    let anchor = |i: usize, j: usize| {
        same_rect(i, j)
            && if i + 1 < o_len && j + 1 < n_len {
                same_rect(i + 1, j + 1)
            } else {
                i + 1 == o_len && j + 1 == n_len
            }
    };
    let mut i = 0usize;
    let mut j = 0usize;
    // No pair ahead with both indices below these is an anchor.
    let (mut old_seen, mut new_seen) = (0usize, 0usize);
    while i < o_len && j < n_len {
        if same_rect(i, j) {
            i += 1;
            j += 1;
            continue;
        }
        // 8-rect micro-lookahead (skips interleaved unchanged ring spans),
        // nearest pair first. The window moved by one pair since a failed
        // search, so only its new edge is compared.
        let max_di = (o_len - i).min(8);
        let max_dj = (n_len - j).min(8);
        let di_seen = old_seen.saturating_sub(i);
        let dj_seen = new_seen.saturating_sub(j);
        let mut found: Option<(usize, usize)> = None;
        let new_edge = if di_seen == 7 && dj_seen == 7 && max_di == 8 && max_dj == 8 {
            // Both windows gained one rectangle: neither matches without a
            // rectangle at the same position in the other window.
            let (old_xy, new_xy) = (old_r[i + 7][1], new_r[j + 7][1]);
            new_r[j..j + 8].iter().any(|rect| rect[1] == old_xy)
                || old_r[i..i + 8].iter().any(|rect| rect[1] == new_xy)
        } else {
            true
        };
        'search: for sum in di_seen.min(dj_seen).max(1)..=(max_di - 1 + max_dj - 1) {
            if !new_edge {
                break;
            }
            let mut di = sum.saturating_sub(max_dj - 1);
            let di_max = sum.min(max_di - 1);
            while di <= di_max {
                let dj = sum - di;
                if di < di_seen && dj < dj_seen {
                    di = di_seen;
                    continue;
                }
                if anchor(i + di, j + dj) {
                    found = Some((di, dj));
                    break 'search;
                }
                di += 1;
            }
        }
        (old_seen, new_seen) = match found {
            Some(_) => (0, 0),
            None => (i + max_di, j + max_dj),
        };
        if let Some((di, dj)) = found {
            for r in &old_r[i..i + di] {
                push_rect(logical_rect(r[1], r[2]));
            }
            for r in &new_r[j..j + dj] {
                push_rect(logical_rect(r[1], r[2]));
            }
            i += di + 1;
            j += dj + 1;
        } else {
            push_rect(logical_rect(old_r[i][1], old_r[i][2]));
            push_rect(logical_rect(new_r[j][1], new_r[j][2]));
            i += 1;
            j += 1;
        }
    }
    for r in &old_r[i..o_len] {
        push_rect(logical_rect(r[1], r[2]));
    }
    for r in &new_r[j..n_len] {
        push_rect(logical_rect(r[1], r[2]));
    }
    if !acc.is_empty() {
        damage.add(acc, screen);
    }

    old.set_position(old_end);
    new.set_position(new_end);
    true
}

/// Bounded stack-only `O(WIN)` hash-indexed resynchronizer (`<= 192` ops,
/// `< 1.9 KB` stack frame safe for 32-bit FreeRTOS stacks). When an animated
/// arc, wrapped text run, or conditional badge inserts or deletes a local run
/// of operations while the surrounding DrawList stays unchanged, re-anchors
/// `old` and `new` onto the nearest matching 2-operation sequence (or matching
/// final operation) and records tight damage only for the displaced operations.
fn try_resync_damage<'a, const MAX_REGIONS: usize>(
    ui: &impl RenderResources,
    old_before: &crate::DrawOps<'a>,
    new_before: &crate::DrawOps<'a>,
    old_out: &mut crate::DrawOps<'a>,
    new_out: &mut crate::DrawOps<'a>,
    damage: &mut DamagePlan<MAX_REGIONS>,
    screen: DamageRect,
) -> Result<bool, DamageError> {
    if try_resync_window::<12, MAX_REGIONS>(
        ui, old_before, new_before, old_out, new_out, damage, screen,
    )? {
        return Ok(true);
    }
    try_resync_window::<192, MAX_REGIONS>(
        ui, old_before, new_before, old_out, new_out, damage, screen,
    )
}

fn try_resync_window<'a, const WIN: usize, const MAX_REGIONS: usize>(
    ui: &impl RenderResources,
    old_before: &crate::DrawOps<'a>,
    new_before: &crate::DrawOps<'a>,
    old_out: &mut crate::DrawOps<'a>,
    new_out: &mut crate::DrawOps<'a>,
    damage: &mut DamagePlan<MAX_REGIONS>,
    screen: DamageRect,
) -> Result<bool, DamageError> {
    #[inline(always)]
    fn hash_op(op: &crate::Operation<'_>) -> u32 {
        let len = op.words.len();
        let clip_mix = (op.clip.x0 as u32)
            .wrapping_mul(0x9e37_79b1)
            ^ (op.clip.y0 as u32).rotate_left(8)
            ^ (op.clip.x1 as u32).rotate_left(16)
            ^ (op.clip.y1 as u32).rotate_left(24);
        let mut h = op.opcode.wrapping_mul(0x85eb_ca77) ^ (len as u32).rotate_left(5) ^ clip_mix;
        let head = len.min(12);
        let mut k = 1usize;
        while k < head {
            h = h
                .wrapping_add(op.words[k].wrapping_mul(0xc2b2_ae3d))
                .rotate_left(11);
            k += 1;
        }
        if len > 12 {
            h ^= op.words[len - 1].wrapping_mul(0x1656_67b1);
        }
        h ^ (h >> 16)
    }

    let mut old_cur = old_before.clone();
    let mut new_cur = new_before.clone();
    let mut old_h1 = [0u32; WIN];
    let mut new_h1 = [0u32; WIN];
    let mut old_n = 0usize;
    let mut new_n = 0usize;
    let mut old_eof = false;
    let mut new_eof = false;

    while old_n < WIN {
        match old_cur.step() {
            Some(Ok(op)) => {
                old_h1[old_n] = hash_op(&op);
                old_n += 1;
            }
            Some(Err(_)) => return Err(DamageError::MalformedDrawList),
            None => {
                old_eof = true;
                break;
            }
        }
    }
    while new_n < WIN {
        match new_cur.step() {
            Some(Ok(op)) => {
                new_h1[new_n] = hash_op(&op);
                new_n += 1;
            }
            Some(Err(_)) => return Err(DamageError::MalformedDrawList),
            None => {
                new_eof = true;
                break;
            }
        }
    }

    if old_n == 0 || new_n == 0 {
        return Ok(false);
    }

    let old_valid = if old_eof { old_n } else { old_n.saturating_sub(1) };
    let new_valid = if new_eof { new_n } else { new_n.saturating_sub(1) };
    if old_valid == 0 || new_valid == 0 {
        return Ok(false);
    }

    let pair_hash = |h: &[u32; WIN], idx: usize, n: usize, eof: bool| -> u32 {
        if idx + 1 < n {
            h[idx].rotate_left(13) ^ h[idx + 1].wrapping_mul(0x9e37_79b1)
        } else {
            debug_assert!(eof);
            h[idx] ^ 0x517c_c1b7
        }
    };

    // 256-bucket chained hash table over `0..old_valid`, inserted in reverse so
    // bucket chains iterate in ascending `i` order.
    let mut head = [0xffu8; 256];
    let mut next = [0xffu8; WIN];
    let mut old_ph = [0u32; WIN];
    for i in (0..old_valid).rev() {
        let ph = pair_hash(&old_h1, i, old_n, old_eof);
        old_ph[i] = ph;
        let b = ((ph ^ (ph >> 8)) & 0xff) as usize;
        next[i] = head[b];
        head[b] = i as u8;
    }

    let op_eq = |a: &crate::Operation<'_>, b: &crate::Operation<'_>| -> bool {
        a.opcode == b.opcode && a.clip == b.clip && same_words(a.words, b.words)
    };

    let mut best: Option<(usize, usize, crate::DrawOps<'a>, crate::DrawOps<'a>)> = None;
    let mut best_sum = usize::MAX;

    for j in 0..new_valid {
        if j >= best_sum {
            break;
        }
        let ph = pair_hash(&new_h1, j, new_n, new_eof);
        let b = ((ph ^ (ph >> 8)) & 0xff) as usize;
        let mut cur = head[b];
        while cur != 0xff {
            let i = cur as usize;
            cur = next[i];
            let sum = i + j;
            if sum == 0 {
                continue;
            }
            if sum >= best_sum {
                break;
            }
            if old_ph[i] != ph {
                continue;
            }
            // Both must either have a next op or both be at EOF.
            let both_have_next = i + 1 < old_n && j + 1 < new_n;
            let both_at_eof = i + 1 == old_n && j + 1 == new_n && old_eof && new_eof;
            if !both_have_next && !both_at_eof {
                continue;
            }

            let mut cand_old = old_before.clone();
            let mut cand_new = new_before.clone();
            cand_old.skip_ops(i);
            cand_new.skip_ops(j);
            let (Some(Ok(oi)), Some(Ok(nj))) = (cand_old.next(), cand_new.next()) else {
                continue;
            };
            if !op_eq(&oi, &nj) || !cand_old.same_clip_state(&cand_new) {
                continue;
            }
            if both_have_next {
                let mut peek_old = cand_old.clone();
                let mut peek_new = cand_new.clone();
                let (Some(Ok(oi1)), Some(Ok(nj1))) = (peek_old.next(), peek_new.next()) else {
                    continue;
                };
                if !op_eq(&oi1, &nj1) {
                    continue;
                }
            }
            best_sum = sum;
            best = Some((i, j, cand_old, cand_new));
            break;
        }
    }

    if let Some((best_i, best_j, cand_old, cand_new)) = best {
        let mut replay_old = old_before.clone();
        for _ in 0..best_i {
            if let Some(Ok(op)) = replay_old.next() {
                damage.add(op_bounds(ui, &op), screen);
            }
        }
        let mut replay_new = new_before.clone();
        for _ in 0..best_j {
            if let Some(Ok(op)) = replay_new.next() {
                damage.add(op_bounds(ui, &op), screen);
            }
        }
        *old_out = cand_old;
        *new_out = cand_new;
        return Ok(true);
    }

    Ok(false)
}

/// The texture an operation samples.
#[inline]
fn sampled_texture(code: u32, words: &[u32]) -> Option<i32> {
    match code {
        spec::draw_op::TEX_QUAD | spec::draw_op::TEX_TRI => words.get(1).map(|&handle| handle as i32),
        _ => None,
    }
}

/// Word-by-word equality. Comparing eight words at a time with XOR keeps
/// short operations inline instead of a `memcmp` call per operation.
#[inline]
fn same_words(a: &[u32], b: &[u32]) -> bool {
    a.len() == b.len()
        && a.chunks(8)
            .zip(b.chunks(8))
            .all(|(x, y)| x.iter().zip(y).fold(0, |diff, (p, q)| diff | (p ^ q)) == 0)
}

/// Compact 20-byte decoded operation of a DrawList: its word range, a hash of
/// everything but its position, and clipped logical bounds (`0..=65535` inside
/// `screen`). Opcode lives at `words[start]`.
#[derive(Clone, Copy)]
struct MotionOp {
    start: u32,
    end: u32,
    shape: u32,
    x0: u16,
    y0: u16,
    x1: u16,
    y1: u16,
}

impl MotionOp {
    #[inline]
    fn new(start: u32, end: u32, shape: u32, bounds: DamageRect) -> Self {
        if bounds.is_empty() {
            Self {
                start,
                end,
                shape,
                x0: 0,
                y0: 0,
                x1: 0,
                y1: 0,
            }
        } else {
            Self {
                start,
                end,
                shape,
                x0: bounds.x0.clamp(0, u16::MAX as i32) as u16,
                y0: bounds.y0.clamp(0, u16::MAX as i32) as u16,
                x1: bounds.x1.clamp(0, u16::MAX as i32) as u16,
                y1: bounds.y1.clamp(0, u16::MAX as i32) as u16,
            }
        }
    }

    #[inline]
    fn code(&self, words: &[u32]) -> u32 {
        words[self.start as usize]
    }

    #[inline]
    fn range(&self) -> core::ops::Range<usize> {
        self.start as usize..self.end as usize
    }

    #[inline]
    fn bounds(&self) -> DamageRect {
        DamageRect::new(
            self.x0 as i32,
            self.y0 as i32,
            self.x1 as i32,
            self.y1 as i32,
        )
    }

    #[inline]
    fn is_empty(&self) -> bool {
        self.x1 <= self.x0 || self.y1 <= self.y0
    }
}

/// How an operation of the current list relates to the previous one.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Relation {
    Same,
    /// Identical words except every position shifted by (dx, dy).
    Moved(i16, i16),
    Changed,
}

/// Operation index meaning "absent from this list" in an [`OpPair`].
const NO_OP: u32 = u32::MAX;

/// One step of the alignment: an operation of each list, or of one list
/// when it appeared or disappeared.
#[derive(Clone, Copy)]
struct OpPair {
    old: u32,
    new: u32,
    relation: Relation,
}

impl OpPair {
    fn new(old: Option<usize>, new: Option<usize>, relation: Relation) -> Self {
        let index = |op: Option<usize>| op.map_or(NO_OP, |op| op as u32);
        Self { old: index(old), new: index(new), relation }
    }

    fn old(&self) -> Option<usize> {
        (self.old != NO_OP).then_some(self.old as usize)
    }

    fn new_op(&self) -> Option<usize> {
        (self.new != NO_OP).then_some(self.new as usize)
    }
}

/// Smallest destination worth a move, in logical pixels.
const MIN_MOTION_AREA: u64 = 1024;
/// Opaque covers evaluated per candidate offset, largest first.
const MAX_COVERS: usize = 16;
/// Rectangles repainted inside the moved one, and the pieces a region added to
/// a plan that moves pixels may fall into.
const MAX_PATCHES: usize = 6;
/// Groups of operations painted over a moved rectangle.
const MAX_GROUPS: usize = 8;

/// Decode `words` into `ops`, reusing its allocation.
fn decode_ops_into(
    ui: &impl RenderResources,
    words: &[u32],
    screen: DamageRect,
    ops: &mut Vec<MotionOp>,
) -> Result<(), DamageError> {
    if words.len() > u32::MAX as usize {
        return Err(DamageError::MalformedDrawList);
    }
    ops.clear();
    let mut start = 0u32;
    for op in crate::DrawOps::new(words, screen) {
        let op = op.map_err(|_| DamageError::MalformedDrawList)?;
        let end = start + op.words.len() as u32;
        ops.push(MotionOp::new(start, end, shape(op.words), op_bounds(ui, &op)));
        start = end;
    }
    Ok(())
}

fn shift(old: u32, new: u32) -> (i32, i32) {
    let (ox, oy) = xy(old);
    let (nx, ny) = xy(new);
    (nx - ox, ny - oy)
}

/// The common offset of `new` from `old`, zero when the words are equal,
/// when the words differ only by positions shifted together. One pass over
/// the words.
fn translation(code: u32, old: &[u32], new: &[u32]) -> Option<(i32, i32)> {
    if old.len() != new.len() {
        return None;
    }
    match code {
        spec::draw_op::RECT | spec::draw_op::GRAD_RECT => {
            same_words(&old[2..], &new[2..]).then(|| shift(old[1], new[1]))
        }
        spec::draw_op::TEX_QUAD => {
            (old[1] == new[1] && same_words(&old[3..], &new[3..])).then(|| shift(old[2], new[2]))
        }
        spec::draw_op::SCISSOR => (old[2] == new[2]).then(|| shift(old[1], new[1])),
        spec::draw_op::TRI => {
            let d = shift(old[1], new[1]);
            (same_words(&old[4..], &new[4..]) && shift(old[2], new[2]) == d && shift(old[3], new[3]) == d)
                .then_some(d)
        }
        spec::draw_op::GLYPH_RUN if old.len() >= 5 => {
            if !same_words(&old[1..3], &new[1..3]) {
                return None;
            }
            let d = shift(old[3], new[3]);
            let glyphs = old[3..].as_chunks::<2>().0.iter().zip(new[3..].as_chunks::<2>().0);
            for (a, b) in glyphs {
                if a[1] != b[1] || shift(a[0], b[0]) != d {
                    return None;
                }
            }
            Some(d)
        }
        _ => same_words(old, new).then_some((0, 0)),
    }
}

fn relate(previous: &[u32], old: &MotionOp, current: &[u32], new: &MotionOp) -> Relation {
    let a = &previous[old.range()];
    let b = &current[new.range()];
    match translation(a[0], a, b) {
        Some((0, 0)) => Relation::Same,
        Some((dx, dy)) => match (i16::try_from(dx), i16::try_from(dy)) {
            (Ok(dx), Ok(dy)) => Relation::Moved(dx, dy),
            _ => Relation::Changed,
        },
        None => Relation::Changed,
    }
}

/// Word index of the position that [`translation`] measures an operation's
/// offset by. None for an operation whose words hold no movable position.
#[inline]
fn position_index(words: &[u32]) -> Option<usize> {
    match words[0] {
        spec::draw_op::RECT | spec::draw_op::GRAD_RECT | spec::draw_op::TRI => Some(1),
        spec::draw_op::TEX_QUAD => Some(2),
        spec::draw_op::GLYPH_RUN if words.len() >= 5 => Some(3),
        _ => None,
    }
}

#[inline]
fn position(words: &[u32]) -> u32 {
    position_index(words).map_or(0, |at| words[at])
}

/// The position `offset` before `at`.
#[inline]
fn before(at: u32, (dx, dy): (i16, i16)) -> u32 {
    (at as u16).wrapping_sub(dx as u16) as u32 | (((at >> 16) as u16).wrapping_sub(dy as u16) as u32) << 16
}

/// Hash of an operation that two operations share when one is the other
/// moved: positions count relative to [`position`].
fn shape(words: &[u32]) -> u32 {
    let mix = |hash: u32, word: u32| (hash ^ word).wrapping_mul(0x9e37_79b1).rotate_left(15);
    let mut hash = mix(words.len() as u32, words[0]);
    let Some(at) = position_index(words) else {
        return words[1..].iter().fold(hash, |hash, &word| mix(hash, word));
    };
    let origin = words[at];
    let relative = |word: u32| before(word, (origin as i16, (origin >> 16) as i16));
    match words[0] {
        spec::draw_op::GLYPH_RUN => {
            hash = mix(mix(hash, words[1]), words[2]);
            for glyph in words[3..].as_chunks::<2>().0 {
                hash = mix(mix(hash, relative(glyph[0])), glyph[1]);
            }
        }
        spec::draw_op::TRI => {
            hash = mix(mix(hash, relative(words[2])), relative(words[3]));
            hash = words[4..].iter().fold(hash, |hash, &word| mix(hash, word));
        }
        _ => {
            for (index, &word) in words.iter().enumerate().skip(1) {
                if index != at {
                    hash = mix(hash, word);
                }
            }
        }
    }
    hash
}

/// Distinct offsets counted while looking for the frame's motion, and the
/// previous operations of one shape tried for each current one.
const MAX_OFFSETS: usize = 24;
const MAX_TWINS: usize = 6;

/// Working storage of [`align_into`].
struct AlignScratch {
    /// Previous operations between the unchanged ends, by shape and position.
    keys: Vec<(u32, u32, u32)>,
    /// Matches of the sequences found so far: previous and current index, and
    /// the match before it.
    matches: Vec<(u32, u32, u32)>,
    /// The match that ends the best sequence of each length.
    tails: Vec<u32>,
    chain: Vec<(u32, u32)>,
}

impl AlignScratch {
    const fn new() -> Self {
        Self { keys: Vec::new(), matches: Vec::new(), tails: Vec::new(), chain: Vec::new() }
    }

    fn trim(&mut self) {
        self.keys.clear();
        self.matches.clear();
        self.tails.clear();
        self.chain.clear();
        trim_excess(&mut self.keys, 32);
        trim_excess(&mut self.matches, 32);
        trim_excess(&mut self.tails, 32);
        trim_excess(&mut self.chain, 32);
    }
}

/// The offset most of the painted area between the lists' unchanged ends moved
/// by. A shape that repeats (a row of identical keys) weighs less for each of
/// its operations.
fn dominant_offset(
    current: &[u32],
    new: &[MotionOp],
    keys: &[(u32, u32, u32)],
) -> Option<(i16, i16)> {
    let mut offsets = [((0i16, 0i16), 0u64); MAX_OFFSETS];
    let mut count = 0usize;
    for op in new.iter().filter(|op| !op.is_empty()) {
        let words = &current[op.range()];
        if position_index(words).is_none() {
            continue;
        }
        let first = keys.partition_point(|key| key.0 < op.shape);
        let twins = keys[first..].iter().take(MAX_TWINS).take_while(|key| key.0 == op.shape);
        let weight = op.bounds().area() / twins.clone().count().max(1) as u64;
        for key in twins {
            let (dx, dy) = shift(key.1, position(words));
            let (Ok(dx), Ok(dy)) = (i16::try_from(dx), i16::try_from(dy)) else { continue };
            if (dx, dy) == (0, 0) {
                continue;
            }
            match offsets[..count].iter_mut().find(|(d, _)| *d == (dx, dy)) {
                Some((_, total)) => *total += weight,
                None if count < MAX_OFFSETS => {
                    offsets[count] = ((dx, dy), weight);
                    count += 1;
                }
                None => {}
            }
        }
    }
    offsets[..count].iter().max_by_key(|&&(_, weight)| weight).map(|&(d, _)| d)
}

/// Pair operations in painter order: the longest common sequence of
/// operations that stayed in place or moved by the frame's dominant offset.
/// Between two matches, operations of one opcode pair up in order and the
/// others stand alone (content entering or leaving a clip, a control that
/// appeared). Scissors paint nothing and are left out.
fn align_into(
    previous: &[u32],
    old: &[MotionOp],
    current: &[u32],
    new: &[MotionOp],
    pairs: &mut Vec<OpPair>,
    scratch: &mut AlignScratch,
) {
    pairs.clear();
    let same = |o: usize, n: usize| {
        old[o].shape == new[n].shape && same_words(&previous[old[o].range()], &current[new[n].range()])
    };
    let shorter = old.len().min(new.len());
    let head = (0..shorter).take_while(|&k| same(k, k)).count();
    let tail = (0..shorter - head)
        .take_while(|&k| same(old.len() - 1 - k, new.len() - 1 - k))
        .count();
    for k in 0..head {
        if painted(current, &new[k]) {
            pairs.push(OpPair::new(Some(k), Some(k), Relation::Same));
        }
    }
    let (old_end, new_end) = (old.len() - tail, new.len() - tail);
    let AlignScratch { keys, matches, tails, chain } = scratch;
    keys.clear();
    keys.extend(
        old[..old_end]
            .iter()
            .enumerate()
            .skip(head)
            .filter(|(_, op)| painted(previous, op))
            .map(|(index, op)| (op.shape, position(&previous[op.range()]), index as u32)),
    );
    keys.sort_unstable();
    let offset = dominant_offset(current, &new[head..new_end], keys);
    // Hunt and Szymanski: the match that ends a sequence of each length at the
    // lowest previous index, taking the candidates of one operation from the
    // highest index down.
    matches.clear();
    tails.clear();
    for (n, op) in new[..new_end].iter().enumerate().skip(head) {
        if !painted(current, op) {
            continue;
        }
        let at = position(&current[op.range()]);
        let mut candidates = [0u32; MAX_TWINS * 2];
        let mut count = 0usize;
        let places = [Some(at), offset.map(|d| before(at, d))];
        for place in places.into_iter().flatten() {
            let first = keys.partition_point(|key| (key.0, key.1) < (op.shape, place));
            for key in keys[first..].iter().take(MAX_TWINS).take_while(|key| (key.0, key.1) == (op.shape, place)) {
                candidates[count] = key.2;
                count += 1;
            }
        }
        let candidates = &mut candidates[..count];
        candidates.sort_unstable_by(|a, b| b.cmp(a));
        for &mut o in candidates {
            let length = tails.partition_point(|&end| matches[end as usize].0 < o);
            if tails.get(length).is_some_and(|&end| matches[end as usize].0 == o) {
                continue;
            }
            let earlier = if length == 0 { NO_OP } else { tails[length - 1] };
            matches.push((o, n as u32, earlier));
            let end = matches.len() as u32 - 1;
            match tails.get_mut(length) {
                Some(tail) => *tail = end,
                None => tails.push(end),
            }
        }
    }
    chain.clear();
    let mut at = tails.last().copied().unwrap_or(NO_OP);
    while at != NO_OP {
        let (o, n, earlier) = matches[at as usize];
        chain.push((o, n));
        at = earlier;
    }
    let (mut o, mut n) = (head, head);
    let last = core::iter::once((old_end as u32, new_end as u32));
    for (to_old, to_new) in chain.iter().rev().copied().chain(last) {
        let (to_old, to_new) = (to_old as usize, to_new as usize);
        loop {
            while o < to_old && !painted(previous, &old[o]) {
                o += 1;
            }
            while n < to_new && !painted(current, &new[n]) {
                n += 1;
            }
            match (o < to_old, n < to_new) {
                (true, true) if old[o].code(previous) == new[n].code(current) => {
                    pairs.push(OpPair::new(Some(o), Some(n), relate(previous, &old[o], current, &new[n])));
                    o += 1;
                    n += 1;
                }
                (false, false) => break,
                // The list with more operations left has the extra one.
                (true, more) if !more || to_old - o >= to_new - n => {
                    pairs.push(OpPair::new(Some(o), None, Relation::Changed));
                    o += 1;
                }
                _ => {
                    pairs.push(OpPair::new(None, Some(n), Relation::Changed));
                    n += 1;
                }
            }
        }
        if to_old < old_end && to_new < new_end {
            pairs.push(OpPair::new(Some(to_old), Some(to_new), relate(previous, &old[to_old], current, &new[to_new])));
            (o, n) = (to_old + 1, to_new + 1);
        }
    }
    for k in 0..tail {
        if painted(current, &new[new_end + k]) {
            pairs.push(OpPair::new(Some(old_end + k), Some(new_end + k), Relation::Same));
        }
    }
}

/// Whether both operations are RECTs of one color, whose pixels do not depend
/// on their position: a pixel under both kept the color it was blended with.
#[inline]
fn same_flat(previous: &[u32], old: &MotionOp, current: &[u32], new: &MotionOp) -> bool {
    old.code(previous) == spec::draw_op::RECT
        && new.code(current) == spec::draw_op::RECT
        && previous[old.start as usize + 3] == current[new.start as usize + 3]
}

/// The largest part of `rect` outside `obstacle`.
fn cut(rect: DamageRect, obstacle: DamageRect) -> DamageRect {
    if rect.intersect(obstacle).is_empty() {
        return rect;
    }
    [
        DamageRect::new(rect.x0, rect.y0, rect.x1, obstacle.y0.min(rect.y1)),
        DamageRect::new(rect.x0, obstacle.y1.max(rect.y0), rect.x1, rect.y1),
        DamageRect::new(rect.x0, rect.y0, obstacle.x0.min(rect.x1), rect.y1),
        DamageRect::new(obstacle.x1.max(rect.x0), rect.y0, rect.x1, rect.y1),
    ]
    .into_iter()
    .max_by_key(|piece| piece.area())
    .unwrap_or(DamageRect::empty())
}

/// Add `rect` to the groups, joining every one whose bounds with it hold
/// little else for the smaller of the two: a button joins its shadow, not the
/// band of rows beside it.
fn group(groups: &mut [DamageRect; MAX_GROUPS], count: &mut usize, mut rect: DamageRect) {
    let waste = |a: DamageRect, b: DamageRect| a.union(b).area().saturating_sub(a.area() + b.area());
    let mut at = 0usize;
    while at < *count {
        if waste(groups[at], rect) <= rect.area().min(groups[at].area()) * 2 {
            rect = rect.union(groups[at]);
            *count -= 1;
            groups[at] = groups[*count];
            at = 0;
        } else {
            at += 1;
        }
    }
    if *count == MAX_GROUPS {
        let nearest = (0..*count).min_by_key(|&k| waste(groups[k], rect)).unwrap_or(0);
        rect = rect.union(groups[nearest]);
        *count -= 1;
        groups[nearest] = groups[*count];
    }
    groups[*count] = rect;
    *count += 1;
}

/// RECT or GRAD_RECT that paints every pixel of its bounds opaquely.
fn opaque_cover(words: &[u32], op: &MotionOp) -> bool {
    let w = &words[op.range()];
    match w[0] {
        spec::draw_op::RECT => w[3] >> 24 == 255,
        spec::draw_op::GRAD_RECT => w[3] >> 24 == 255 && w[4] >> 24 == 255,
        _ => false,
    }
}

/// Scissors paint nothing; a clip change shows up as different clipped
/// bounds on the operations it affects.
#[inline]
fn painted(words: &[u32], op: &MotionOp) -> bool {
    let code = op.code(words);
    code != spec::draw_op::SCISSOR && code != spec::draw_op::SCISSOR_POP
}

/// The largest rectangle in `changed` whose pixels moved by `(dx, dy)`, and the rectangles
/// inside it that did not and repaint after the move. Its pixels are covered
/// by an opaque operation that follows the offset, and painted over only by
/// operations that follow it. An operation follows the offset where both
/// frames paint it when it moved by the offset, or when it is a flat RECT
/// of one color, whose pixels do not depend on position. Any other operation
/// over the cover (a floating button, a scroll bar) cuts it at its edge, or
/// becomes a patch where the cut would lose more than twice its pixels.
#[allow(clippy::too_many_arguments)]
fn safe_rect(
    previous: &[u32],
    current: &[u32],
    old: &[MotionOp],
    new: &[MotionOp],
    pairs: &[OpPair],
    (dx, dy): (i16, i16),
    changed: DamageRect,
    covers: &mut Vec<(u32, DamageRect)>,
    obstacles: &mut Vec<(u32, DamageRect)>,
) -> (DamageRect, Vec<DamageRect>) {
    let moved = Relation::Moved(dx, dy);
    let (dx, dy) = (dx as i32, dy as i32);
    let flat = |o: usize, n: usize| same_flat(previous, &old[o], current, &new[n]);
    covers.clear();
    // Rectangles whose pixels may differ from the moved ones, in painter
    // order of the pair that paints them.
    obstacles.clear();
    for (index, pair) in pairs.iter().enumerate() {
        let index = index as u32;
        match (pair.old(), pair.new_op()) {
            (Some(o), Some(n)) if pair.relation == moved || flat(o, n) => {
                if !painted(current, &new[n]) {
                    continue;
                }
                let before = old[o].bounds().offset(dx, dy);
                let new_bounds = new[n].bounds();
                let both = new_bounds.intersect(before).intersect(changed);
                if opaque_cover(current, &new[n]) && !both.is_empty() {
                    covers.push((index, both));
                }
                if new_bounds != before {
                    let pieces = new_bounds
                        .subtract(before)
                        .into_iter()
                        .chain(before.subtract(new_bounds));
                    obstacles.extend(
                        pieces
                            .filter(|piece| !piece.is_empty())
                            .map(|piece| (index, piece)),
                    );
                }
            }
            (o, n) => {
                if let Some(n) = n.filter(|&n| painted(current, &new[n]) && !new[n].is_empty()) {
                    obstacles.push((index, new[n].bounds()));
                }
                if let Some(o) = o.filter(|&o| painted(previous, &old[o]) && !old[o].is_empty()) {
                    obstacles.push((index, old[o].bounds().offset(dx, dy)));
                }
            }
        }
    }
    covers.sort_by_key(|(_, cover)| core::cmp::Reverse(cover.area()));
    covers.truncate(MAX_COVERS);
    let mut safe: Vec<DamageRect> = Vec::with_capacity(covers.len());
    let mut patches: Vec<DamageRect> = Vec::new();
    for &(index, mut cover) in covers.iter() {
        // The larger ones are done: a panel inside one of them adds nothing.
        if safe.iter().any(|safe| safe.intersect(cover) == cover) {
            continue;
        }
        let later = obstacles.partition_point(|&(at, _)| at <= index);
        // One control paints many operations (corners, edges, shadow, label):
        // group them before deciding how to keep clear of it.
        let mut groups = [DamageRect::empty(); MAX_GROUPS];
        let mut count = 0usize;
        for &(_, obstacle) in &obstacles[later..] {
            let hit = cover.intersect(obstacle);
            if !hit.is_empty() {
                group(&mut groups, &mut count, hit);
            }
        }
        let mut groups = &mut groups[..count];
        while let Some(at) = groups.iter().position(|group| {
            let hit = group.intersect(cover);
            let lost = cover.area() - cut(cover, hit).area();
            hit.is_empty() || lost <= hit.area() * 2
        }) {
            cover = cut(cover, groups[at].intersect(cover));
            let last = groups.len() - 1;
            groups.swap(at, last);
            groups = &mut groups[..last];
        }
        if !cover.is_empty() {
            safe.push(cover);
            patches.extend(groups.iter().map(|group| group.intersect(cover)));
        }
    }
    // Safety holds per pixel, so rectangles that share a full edge merge.
    let mut best = DamageRect::empty();
    while let Some(start) = (0..safe.len()).max_by_key(|&k| safe[k].area()) {
        let mut merged = safe.swap_remove(start);
        loop {
            let next = safe.iter().position(|r| {
                (r.x0 == merged.x0 && r.x1 == merged.x1 && r.y0 <= merged.y1 && merged.y0 <= r.y1)
                    || (r.y0 == merged.y0 && r.y1 == merged.y1 && r.x0 <= merged.x1 && merged.x0 <= r.x1)
            });
            let Some(next) = next else { break };
            merged = merged.union(safe.swap_remove(next));
        }
        if merged.area() > best.area() {
            best = merged;
        }
    }
    patches.retain_mut(|patch| {
        *patch = patch.intersect(best);
        !patch.is_empty()
    });
    (best, patches)
}

fn motion_damage<const MAX_REGIONS: usize>(
    previous: &[u32],
    old: &[MotionOp],
    current: &[u32],
    new: &[MotionOp],
    screen: DamageRect,
    scratch: &mut MotionScratch,
) -> DamagePlan<MAX_REGIONS> {
    let MotionScratch { pairs, align, covers, obstacles } = scratch;
    align_into(previous, old, current, new, pairs, align);
    let mut damage = DamagePlan::empty(screen);
    let mut offsets: Vec<((i16, i16), u64)> = Vec::new();
    for pair in pairs.iter() {
        if pair.relation == Relation::Same {
            if let (Some(o), Some(n)) = (pair.old(), pair.new_op()) {
                let old_b = old[o].bounds();
                let new_b = new[n].bounds();
                if painted(current, &new[n]) && old_b != new_b {
                    damage.add(old_b, screen);
                    damage.add(new_b, screen);
                }
            }
            continue;
        }
        let kept = match (pair.old(), pair.new_op()) {
            (Some(o), Some(n)) if same_flat(previous, &old[o], current, &new[n]) => {
                old[o].bounds().intersect(new[n].bounds())
            }
            _ => DamageRect::empty(),
        };
        let mut changed = |bounds: DamageRect| {
            for piece in bounds.subtract(kept) {
                damage.add(piece, screen);
            }
        };
        if let Some(o) = pair.old() {
            changed(old[o].bounds());
        }
        if let Some(n) = pair.new_op() {
            let new_b = new[n].bounds();
            changed(new_b);
            if let Relation::Moved(dx, dy) = pair.relation {
                let area = new_b.area();
                match offsets.iter_mut().find(|(d, _)| *d == (dx, dy)) {
                    Some((_, total)) => *total += area,
                    None => offsets.push(((dx, dy), area)),
                }
            }
        }
    }
    offsets.sort_by_key(|&(_, area)| core::cmp::Reverse(area));
    // Only damaged pixels need to move; the rest already hold their value.
    let useful = |safe: DamageRect| {
        damage
            .regions()
            .iter()
            .fold(DamageRect::empty(), |bounds, &region| bounds.union(region.intersect(safe)))
    };
    let mut motion: Option<((i16, i16), DamageRect, Vec<DamageRect>, u64)> = None;
    for &(d, area) in offsets.iter().take(3) {
        if area < MIN_MOTION_AREA {
            continue;
        }
        let (safe, patches) = safe_rect(previous, current, old, new, pairs, d, damage.bounds(), covers, obstacles);
        let destination = useful(safe.intersect(screen));
        let repainted: u64 = patches.iter().map(|patch| patch.intersect(destination).area()).sum();
        let saved = destination.area().saturating_sub(repainted);
        if saved >= MIN_MOTION_AREA && motion.as_ref().is_none_or(|(_, _, _, most)| saved > *most) {
            motion = Some((d, destination, patches, saved));
        }
    }
    let Some(((dx, dy), destination, patches, _)) = motion else {
        return damage;
    };
    let mut remaining = DamagePlan::empty(screen);
    for &region in damage.regions() {
        for piece in region.subtract(destination) {
            remaining.add_apart(piece);
        }
    }
    for patch in patches {
        remaining.add_apart(patch.intersect(destination));
    }
    remaining.motion = Some(DamageMotion { destination, dx: dx as i32, dy: dy as i32 });
    remaining
}

#[inline]
fn validate_draw_list(
    words: &[u32],
    screen: DamageRect,
) -> Result<(), DamageError> {
    crate::validate(words, screen).map_err(|_| DamageError::MalformedDrawList)
}

fn glyph_run_bounds(ui: &impl RenderResources, words: &[u32], clip: DamageRect) -> DamageRect {
    if words.len() < 3 || words[2] >> 24 == 0 {
        return DamageRect::empty();
    }
    let slot = (words[1] & 0xff) as u8;
    let Some(atlas) = ui.font_atlas(slot) else {
        return DamageRect::empty();
    };
    let mut bounds = DamageRect::empty();
    for glyph in words[3..].as_chunks::<2>().0 {
        let gid = (glyph[1] & 0xffff) as u16;
        if gid >= atlas.glyph_count {
            continue;
        }
        let (x, y) = xy(glyph[0]);
        bounds = bounds.union(DamageRect::new(
            x,
            y,
            x + atlas.cell_w as i32,
            y + atlas.cell_h as i32,
        ));
    }
    bounds.intersect(clip)
}

fn triangle_bounds(vertices: [u32; 3], clip: DamageRect) -> DamageRect {
    let [(x0, y0), (x1, y1), (x2, y2)] = vertices.map(xy);
    DamageRect::new(
        x0.min(x1).min(x2),
        y0.min(y1).min(y2),
        x0.max(x1).max(x2),
        y0.max(y1).max(y2),
    )
    .intersect(clip)
}

#[inline]
fn xy(word: u32) -> (i32, i32) {
    (
        (word & 0xffff) as u16 as i16 as i32,
        (word >> 16) as u16 as i16 as i32,
    )
}

use crate::logical_rect;
