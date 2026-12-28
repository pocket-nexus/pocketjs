//! Register drivers and complete a frame's rendering and display transfers.
//!
//! Drivers can identify retained output buffers for incremental damage. GRAM
//! displays can overlap two CPU staging buffers when they declare that acquire
//! does not reuse storage read by a pending transfer. A Deferred renderer's
//! frame stays in flight until the next present, so its device work overlaps
//! the caller's next guest turn.

use alloc::{boxed::Box, collections::VecDeque, vec::Vec};
use core::{any::Any, cell::RefCell};

use pocket_drivers::{
    BufferIdentity, DamageRect, DisplayDescriptor, DisplayError, DisplayOutput, DisplayRole,
    DrawList, FontView, FrameInput, PixelFormat, Rect, RenderError, RenderResources, Renderer,
    RendererDescriptor, Synchronization, Target, TargetOwnership, TexView, HOST_DAMAGE_RECTS,
};
use pocket_render::damage::{DamagePolicy, DamageTarget, DamageTracker, DEFAULT_DAMAGE_REGIONS};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RendererId(u32);

impl RendererId {
    pub const SOFTWARE: Self = Self(0);
    pub const fn from_raw(value: u32) -> Self {
        Self(value)
    }
    pub const fn as_raw(self) -> u32 {
        self.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DisplayId(usize);

impl DisplayId {
    pub const fn from_raw(value: usize) -> Self {
        Self(value)
    }
    pub const fn as_raw(self) -> usize {
        self.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum PresentError {
    InvalidRenderer,
    InvalidRendererDescriptor,
    InvalidDisplayDescriptor,
    IncompatibleRenderer,
    BudgetExceeded,
    InvalidFrame,
    MissingAuxiliary,
    InvalidTarget(DisplayId),
    Acquire(DisplayId, DisplayError),
    Render(DisplayId, RenderError),
    RenderWait(DisplayId, RenderError),
    Flush(DisplayId, DisplayError),
    DisplayWait(DisplayId, DisplayError),
}

type ErasedValue = Box<dyn Any>;

trait ErasedRenderer {
    fn render(
        &mut self,
        frame: &mut FrameInput<'_>,
        zero_copy: bool,
    ) -> Result<ErasedValue, RenderError>;
    fn wait(&mut self, submission: &dyn Any) -> Result<(), RenderError>;
    fn retire(&mut self, submission: ErasedValue);
}

struct RendererAdapter<R>(R);

impl<R: Renderer> ErasedRenderer for RendererAdapter<R>
where
    R::Submission: 'static,
{
    fn render(
        &mut self,
        frame: &mut FrameInput<'_>,
        zero_copy: bool,
    ) -> Result<ErasedValue, RenderError> {
        let submission = if zero_copy {
            // SAFETY: this adapter is private to Coordinator. For Immediate
            // renderers its frame guard waits before the caller's
            // DrawLists/resources or the per-display resource wrappers/damage
            // arrays can be changed or released. Deferred renderers take this
            // path only after `enable_deferred_zero_copy`, whose caller keeps
            // the storage `borrowed_textures` reports until retirement.
            unsafe { self.0.render_zero_copy(frame) }
        } else {
            self.0.render(frame)
        }?;
        Ok(Box::new(submission))
    }
    fn wait(&mut self, submission: &dyn Any) -> Result<(), RenderError> {
        self.0.wait(
            submission
                .downcast_ref()
                .expect("matching renderer submission"),
        )
    }
    fn retire(&mut self, submission: ErasedValue) {
        self.0
            .retire(*submission.downcast().expect("matching renderer submission"));
    }
}

trait ErasedDisplay {
    fn descriptor(&self) -> DisplayDescriptor;
    fn frame_identity(&mut self) -> Result<Option<BufferIdentity>, DisplayError>;
    fn acquire(&mut self, region: Rect) -> Result<Target<'_>, DisplayError>;
    fn flush(&mut self, regions: &[Rect]) -> Result<ErasedValue, DisplayError>;
    fn wait(&mut self, token: ErasedValue) -> Result<(), DisplayError>;
    fn move_pixels(&mut self, destination: Rect, dx: i32, dy: i32) -> Result<(), DisplayError>;
    fn host_damage(&mut self, out: &mut [Rect; HOST_DAMAGE_RECTS]) -> usize;
}

struct DisplayAdapter<D>(D);

impl<D: DisplayOutput> ErasedDisplay for DisplayAdapter<D>
where
    D::Token: 'static,
{
    fn descriptor(&self) -> DisplayDescriptor {
        self.0.descriptor()
    }
    fn frame_identity(&mut self) -> Result<Option<BufferIdentity>, DisplayError> {
        self.0.frame_identity()
    }
    fn acquire(&mut self, region: Rect) -> Result<Target<'_>, DisplayError> {
        self.0.acquire(region)
    }
    fn flush(&mut self, regions: &[Rect]) -> Result<ErasedValue, DisplayError> {
        self.0
            .flush(regions)
            .map(|token| Box::new(token) as ErasedValue)
    }
    fn wait(&mut self, token: ErasedValue) -> Result<(), DisplayError> {
        self.0
            .wait(*token.downcast().expect("matching display token"))
    }
    fn move_pixels(&mut self, destination: Rect, dx: i32, dy: i32) -> Result<(), DisplayError> {
        self.0.move_pixels(destination, dx, dy)
    }
    fn host_damage(&mut self, out: &mut [Rect; HOST_DAMAGE_RECTS]) -> usize {
        self.0.host_damage(out)
    }
}

struct RegisteredRenderer {
    descriptor: RendererDescriptor,
    driver: Option<Box<dyn ErasedRenderer>>,
}

/// The integer logical-to-physical scales a coordinator accepts. The runtime
/// selects scales in this range; a scale outside it is
/// `InvalidRendererDescriptor`, with or without a software renderer.
const SCALES: core::ops::RangeInclusive<u32> = 1..=4;

/// Builds the slot 0 renderer for a scale. It holds the program's rescale
/// callback and the descriptor the first renderer declared.
type SoftwareRescale = Box<dyn FnMut(u32) -> Result<RegisteredRenderer, PresentError>>;

fn check_renderer_descriptor(descriptor: &RendererDescriptor) -> Result<(), PresentError> {
    if descriptor.draw_list_version() != pocket_spec::DRAW_LIST_VERSION
        || descriptor.formats().is_empty()
        || (descriptor.target_ownership() == TargetOwnership::CpuVisible
            && descriptor.synchronization() != Synchronization::Immediate)
    {
        return Err(PresentError::InvalidRendererDescriptor);
    }
    Ok(())
}

fn same_descriptor(a: &RendererDescriptor, b: &RendererDescriptor) -> bool {
    a.formats() == b.formats()
        && a.target_ownership() == b.target_ownership()
        && a.synchronization() == b.synchronization()
        && a.draw_list_version() == b.draw_list_version()
        && a.zero_copy() == b.zero_copy()
}

struct Pending {
    submission: ErasedValue,
    render_waited: bool,
    display_in_call: bool,
    damage: Box<[Rect]>,
    token: Option<ErasedValue>,
    /// Completion waits for the next present: the renderer is Deferred.
    defer: bool,
    /// Rendered through `render_zero_copy`; texture storage stays borrowed.
    zero_copy: bool,
}

/// A Deferred renderer's submission for one display, completed by the next
/// present. `pending.token` is set when a queued flush already ran.
struct Deferred {
    frame: u64,
    pending: Pending,
}

struct RegisteredDisplay {
    descriptor: DisplayDescriptor,
    driver: Option<Box<dyn ErasedDisplay>>,
    renderer: RendererId,
    strip_height: u32,
    reserved_bytes: usize,
    /// The tops of the strips the frame still has to visit, the next one last.
    strips: Vec<u32>,
    /// Physical pixels the display brings into the frame by itself: it may
    /// still be moving them when the first strip arrives.
    moving: Vec<Rect>,
    damage: Vec<Rect>,
    pending: Option<Pending>,
    deferred: Option<Deferred>,
    acquired_damage: Option<Box<[Rect]>>,
    transfers: VecDeque<Pending>,
    histories: Vec<(BufferIdentity, DamageTracker)>,
    history_slot: Option<usize>,
    history_valid: bool,
    /// `shown_copy` displays: what the buffer this frame draws lacks, namely
    /// the rectangles in which the presented frame differs from the one
    /// before it.
    behind: Vec<Rect>,
    /// The rectangles this frame changes, `behind` for the next one, and the
    /// buffer it draws.
    changed: Vec<Rect>,
    drawing: Option<BufferIdentity>,
}

impl RegisteredDisplay {
    fn invalidate(&mut self) {
        self.history_valid = false;
        for (_, tracker) in &mut self.histories {
            tracker.invalidate();
        }
    }
}

/// A frame boundary over drivers which may submit asynchronous work. It owns
/// the registered drivers and erases their token types.
///
/// Immediate renderers complete each frame inside `present`. A display bound
/// to a Deferred renderer keeps its submission in flight after `present`
/// returns; the next `present`, `complete`, display refresh or destruction
/// completes it before the display is acquired again.
///
/// The budget accounts for host CPU framebuffer storage across all displays;
/// device-owned targets consume no host framebuffer reservation. Double-buffer
/// descriptors reserve two buffers. Pipelined strips retain both transfers
/// until their terminal waits before reusing storage. Drivers own the actual allocation and must honor the
/// requested region/stride; the coordinator allocates no pixel staging buffer.
pub struct Coordinator {
    scale: u32,
    frame_buffer_budget: usize,
    renderers: Vec<RegisteredRenderer>,
    displays: Vec<RegisteredDisplay>,
    /// Sequence number of the latest `present` call.
    frame: u64,
    /// Texture handles read by in-flight zero-copy Deferred submissions.
    borrowed: Vec<i32>,
    /// The caller keeps borrowed texture storage until retirement
    /// (`enable_deferred_zero_copy`).
    deferred_zero_copy: bool,
    /// Rebuilds slot 0 when the scale changes; set by `set_software_renderer`.
    software: Option<SoftwareRescale>,
}

impl Coordinator {
    /// A coordinator at `scale` whose slot 0 ([`RendererId::SOFTWARE`]) is
    /// empty until [`Coordinator::set_software_renderer`]; `add_renderer`
    /// numbers renderers from 1.
    pub fn new(scale: u32, frame_buffer_budget: usize) -> Result<Self, PresentError> {
        if !SCALES.contains(&scale) {
            return Err(PresentError::InvalidRendererDescriptor);
        }
        let empty = RendererDescriptor::new(
            &[PixelFormat::Rgba8888],
            TargetOwnership::CpuVisible,
            Synchronization::Immediate,
            pocket_spec::DRAW_LIST_VERSION,
            false,
        )
        .map_err(|_| PresentError::InvalidRendererDescriptor)?;
        Ok(Self {
            scale,
            frame_buffer_budget,
            // The descriptor of an empty slot is never read: every use checks
            // for a driver first.
            renderers: alloc::vec![RegisteredRenderer {
                descriptor: empty,
                driver: None,
            }],
            displays: Vec::new(),
            frame: 0,
            borrowed: Vec::new(),
            deferred_zero_copy: false,
            software: None,
        })
    }

    /// Install the renderer that [`RendererId::SOFTWARE`] (slot 0) names.
    /// `renderer` serves the current scale. `rescale` returns a renderer for
    /// a new scale; [`Coordinator::set_scale`] and
    /// [`Coordinator::refresh_displays`] call it and replace slot 0 with the
    /// result, which must declare the same descriptor. Slot 0 accepts one
    /// installation, before any display binds it.
    pub fn set_software_renderer<R, F>(
        &mut self,
        renderer: R,
        mut rescale: F,
    ) -> Result<(), PresentError>
    where
        R: Renderer + 'static,
        R::Submission: 'static,
        F: FnMut(u32) -> Result<R, RenderError> + 'static,
    {
        if self.software.is_some() {
            return Err(PresentError::InvalidRenderer);
        }
        let descriptor = renderer.descriptor();
        check_renderer_descriptor(&descriptor)?;
        self.renderers[RendererId::SOFTWARE.0 as usize] = RegisteredRenderer {
            descriptor,
            driver: Some(Box::new(RendererAdapter(renderer))),
        };
        self.software = Some(Box::new(move |scale| {
            let renderer = rescale(scale).map_err(|_| PresentError::InvalidRendererDescriptor)?;
            let rescaled = renderer.descriptor();
            if !same_descriptor(&rescaled, &descriptor) {
                return Err(PresentError::InvalidRendererDescriptor);
            }
            Ok(RegisteredRenderer {
                descriptor: rescaled,
                driver: Some(Box::new(RendererAdapter(renderer))),
            })
        }));
        Ok(())
    }

    /// The slot 0 renderer for `scale`, or None while the slot is empty.
    fn software_renderer(
        &mut self,
        scale: u32,
    ) -> Result<Option<RegisteredRenderer>, PresentError> {
        if !SCALES.contains(&scale) {
            return Err(PresentError::InvalidRendererDescriptor);
        }
        self.software
            .as_mut()
            .map(|rescale| rescale(scale))
            .transpose()
    }

    /// Change the logical-to-physical scale after package admission. This
    /// replaces only the slot 0 software renderer, through the rescale
    /// callback `set_software_renderer` installed; custom renderers retain
    /// their own configuration. Call before the next presentation begins.
    pub fn set_scale(&mut self, scale: u32) -> Result<(), PresentError> {
        self.complete()?;
        if self
            .displays
            .iter()
            .any(|display| display.pending.is_some())
        {
            return Err(PresentError::InvalidFrame);
        }
        let software = self.software_renderer(scale)?;
        for display in &self.displays {
            validate_display(&display.descriptor, scale)?;
        }
        if let Some(software) = software {
            self.renderers[RendererId::SOFTWARE.0 as usize] = software;
        }
        self.scale = scale;
        self.invalidate();
        Ok(())
    }

    /// Re-read program-owned output descriptors at a terminal frame boundary.
    /// In-flight Deferred frames complete first; a failed completion returns
    /// its error before registration changes. Validation and budget planning
    /// finish before registration changes. A primary display must have the
    /// requested physical viewport.
    pub fn refresh_displays(&mut self, scale: u32, primary: [u32; 2]) -> Result<(), PresentError> {
        self.complete()?;
        let software = self.software_renderer(scale)?;
        if self
            .displays
            .iter()
            .any(|d| d.pending.is_some() || !d.transfers.is_empty())
        {
            return Err(PresentError::InvalidFrame);
        }
        let mut descriptors = Vec::with_capacity(self.displays.len());
        for (i, display) in self.displays.iter().enumerate() {
            let descriptor = display
                .driver
                .as_ref()
                .ok_or(PresentError::InvalidTarget(DisplayId(i)))?
                .descriptor();
            validate_display(&descriptor, scale)?;
            let renderer = &self.renderers[display.renderer.0 as usize];
            if renderer.driver.is_none()
                || descriptor.target_ownership != renderer.descriptor.target_ownership()
                || !renderer.descriptor.formats().contains(&descriptor.format)
            {
                return Err(PresentError::IncompatibleRenderer);
            }
            if descriptor.role != display.descriptor.role
                || descriptor.role == DisplayRole::Primary
                    && [descriptor.width, descriptor.height] != primary
            {
                return Err(PresentError::InvalidDisplayDescriptor);
            }
            descriptors.push(descriptor);
        }
        let plans = budget_plans(&descriptors, self.frame_buffer_budget)?;
        if let Some(software) = software {
            self.renderers[RendererId::SOFTWARE.0 as usize] = software;
        }
        for ((display, descriptor), plan) in self.displays.iter_mut().zip(descriptors).zip(plans) {
            display.descriptor = descriptor;
            display.strip_height = plan.rows;
            display.reserved_bytes = plan.bytes;
            display.acquired_damage = None;
        }
        self.scale = scale;
        self.invalidate();
        Ok(())
    }

    pub fn scale(&self) -> u32 {
        self.scale
    }

    pub fn add_renderer<R: Renderer + 'static>(
        &mut self,
        renderer: R,
    ) -> Result<RendererId, PresentError>
    where
        R::Submission: 'static,
    {
        let descriptor = renderer.descriptor();
        check_renderer_descriptor(&descriptor)?;
        let id = u32::try_from(self.renderers.len()).map_err(|_| PresentError::InvalidRenderer)?;
        if id == u32::MAX {
            return Err(PresentError::InvalidRenderer);
        }
        self.renderers.push(RegisteredRenderer {
            descriptor,
            driver: Some(Box::new(RendererAdapter(renderer))),
        });
        Ok(RendererId(id))
    }

    pub fn add_display<D: DisplayOutput + 'static>(
        &mut self,
        display: D,
        renderer: RendererId,
    ) -> Result<DisplayId, PresentError>
    where
        D::Token: 'static,
    {
        let registered = self
            .renderers
            .get(renderer.0 as usize)
            .ok_or(PresentError::InvalidRenderer)?;
        if registered.driver.is_none() {
            return Err(PresentError::InvalidRenderer);
        }
        let renderer_descriptor = registered.descriptor;
        let descriptor = display.descriptor();
        validate_display(&descriptor, self.scale)?;
        if descriptor.target_ownership != renderer_descriptor.target_ownership()
            || !renderer_descriptor.formats().contains(&descriptor.format)
        {
            return Err(PresentError::IncompatibleRenderer);
        }
        if renderer == RendererId::SOFTWARE
            && descriptor
                .width
                .checked_mul(descriptor.height)
                .is_none_or(|pixels| pixels > i32::MAX as u32)
        {
            return Err(PresentError::InvalidDisplayDescriptor);
        }
        let descriptors = self
            .displays
            .iter()
            .map(|display| display.descriptor)
            .chain(core::iter::once(descriptor))
            .collect::<Vec<_>>();
        let plans = budget_plans(&descriptors, self.frame_buffer_budget)?;
        let id = DisplayId(self.displays.len());
        self.displays.push(RegisteredDisplay {
            descriptor,
            driver: Some(Box::new(DisplayAdapter(display))),
            renderer,
            strip_height: 0,
            reserved_bytes: 0,
            strips: Vec::new(),
            moving: Vec::new(),
            damage: Vec::new(),
            pending: None,
            deferred: None,
            acquired_damage: None,
            transfers: VecDeque::new(),
            histories: Vec::new(),
            history_slot: None,
            history_valid: false,
            behind: Vec::new(),
            changed: Vec::new(),
            drawing: None,
        });
        for (display, plan) in self.displays.iter_mut().zip(plans) {
            display.strip_height = plan.rows;
            display.reserved_bytes = plan.bytes;
        }
        Ok(id)
    }

    pub fn display_descriptors(&self) -> impl ExactSizeIterator<Item = &DisplayDescriptor> {
        self.displays.iter().map(|display| &display.descriptor)
    }

    pub fn display_descriptor(&self, display: DisplayId) -> Option<&DisplayDescriptor> {
        self.displays
            .get(display.0)
            .map(|display| &display.descriptor)
    }

    pub fn history_valid(&self, display: DisplayId) -> Option<bool> {
        self.displays
            .get(display.0)
            .map(|display| display.history_valid)
    }

    pub fn strip_height(&self, display: DisplayId) -> Option<u32> {
        self.displays
            .get(display.0)
            .map(|display| display.strip_height)
    }

    pub fn reserved_frame_buffer_bytes(&self) -> usize {
        self.displays
            .iter()
            .map(|display| display.reserved_bytes)
            .sum()
    }

    pub fn invalidate(&mut self) {
        for display in &mut self.displays {
            display.invalidate();
        }
    }

    /// Let zero-copy Deferred renderers read texture storage after `present`
    /// returns. Without this call they render through the copying `render`;
    /// Immediate zero-copy renderers are unaffected.
    ///
    /// # Safety
    /// After every present the caller keeps the pixel and palette storage of
    /// each handle in `borrowed_textures()` alive and unchanged until
    /// `retired_frame()` reaches the reported frame, including when the
    /// resources object passed to present is mutated or dropped.
    pub unsafe fn enable_deferred_zero_copy(&mut self) {
        self.deferred_zero_copy = true;
    }

    /// Sequence number of the latest `present` call; zero before the first.
    pub fn frame(&self) -> u64 {
        self.frame
    }

    /// Every submission of this frame and all earlier frames has retired.
    /// Equals `frame()` when no Deferred frame is in flight.
    pub fn retired_frame(&self) -> u64 {
        self.displays
            .iter()
            .filter_map(|display| display.deferred.as_ref())
            .map(|deferred| deferred.frame - 1)
            .min()
            .unwrap_or(self.frame)
    }

    /// Texture handles whose pixel or palette storage an in-flight zero-copy
    /// Deferred submission reads, and the frame that submitted them. The
    /// caller keeps that storage alive and unchanged until `retired_frame()`
    /// reaches the frame. Handles are sorted and unique.
    pub fn borrowed_textures(&self) -> Option<(u64, &[i32])> {
        let frame = self
            .displays
            .iter()
            .filter_map(|display| display.deferred.as_ref())
            .filter(|deferred| deferred.pending.zero_copy)
            .map(|deferred| deferred.frame)
            .max()?;
        Some((frame, &self.borrowed))
    }

    /// Complete every in-flight Deferred frame: renderer wait, then display
    /// flush, or display wait alone when a queued flush already ran, then
    /// retirement. Displays complete in reverse order. All work is terminal on
    /// return. A failure invalidates only the failed display's damage history;
    /// the first error is returned. With nothing in flight this returns Ok.
    pub fn complete(&mut self) -> Result<(), PresentError> {
        let mut any = false;
        for display in &mut self.displays {
            if let Some(deferred) = display.deferred.take() {
                debug_assert!(display.pending.is_none());
                display.pending = Some(deferred.pending);
                any = true;
            }
        }
        if !any {
            return Ok(());
        }
        self.borrowed.clear();
        let mut frame = FrameGuard {
            coordinator: self,
            rendering: None,
            committed: false,
        };
        let failure = frame.finish_round(false);
        let failure = frame.drain_transfers().or(failure);
        // Failures invalidated their own display. Only an unwinding driver
        // call leaves this guard uncommitted and invalidates every display.
        frame.committed = true;
        failure.map_or(Ok(()), Err)
    }

    /// Complete in-flight Deferred frames, then present both roles. Immediate
    /// renderers finish every render/display wait and retirement before this
    /// returns; Deferred renderers return after submission, with a queued
    /// flush when the display declares `queued_flush`. Any failure, including
    /// one that follows a Deferred submission, leaves no work in flight.
    /// A failed completion of the previous frame returns its error before the
    /// new frame is acquired. Several displays may hold live
    /// submissions from the same renderer; completion drains in reverse display
    /// order. A strip is reacquired only after its previous transfer terminates.
    /// If render unwinds before returning a submission, its renderer is
    /// destroyed to stop hardware and every display using it is disabled.
    /// Further presentation rejects the disabled registration.
    ///
    /// CPU primary geometry must match the resources' viewport at this scale.
    /// Device-owned renderers map that logical viewport to their physical target.
    /// Auxiliary viewport dimensions come from its display dimensions / scale;
    /// resource lookup and revisions still refer to the same application.
    pub fn present(
        &mut self,
        primary: &DrawList,
        auxiliary: Option<&DrawList>,
        resources: &dyn RenderResources,
    ) -> Result<(), PresentError> {
        self.complete()?;
        let result = self.present_inner(primary, auxiliary, resources, None);
        if result.is_err() {
            self.invalidate();
        }
        result
    }

    /// Draw host overlays after each device-owned UI submission and before its
    /// terminal render wait or queued flush. The callback must use the same
    /// device/context and finish submitting commands before returning. All
    /// outputs must be device-owned. Each callback runs once per display;
    /// damage is full because host overlay changes are not represented by the
    /// UI DrawList. In-flight Deferred frames complete first, as in `present`.
    pub fn present_with_overlay(
        &mut self,
        primary: &DrawList,
        auxiliary: Option<&DrawList>,
        resources: &dyn RenderResources,
        mut overlay: impl FnMut(DisplayId),
    ) -> Result<(), PresentError> {
        if self
            .displays
            .iter()
            .any(|d| d.descriptor.target_ownership != TargetOwnership::DeviceOwned)
        {
            return Err(PresentError::IncompatibleRenderer);
        }
        self.complete()?;
        let result = self.present_inner(primary, auxiliary, resources, Some(&mut overlay));
        // External commands are absent from the tracked DrawList, so a later
        // ordinary presentation must not reuse the overlay's retained pixels.
        self.invalidate();
        result
    }

    fn present_inner(
        &mut self,
        primary: &DrawList,
        auxiliary: Option<&DrawList>,
        resources: &dyn RenderResources,
        mut overlay: Option<&mut dyn FnMut(DisplayId)>,
    ) -> Result<(), PresentError> {
        for (index, display) in self.displays.iter().enumerate() {
            if self.renderers[display.renderer.0 as usize].driver.is_none() {
                return Err(PresentError::InvalidRenderer);
            }
            if display.driver.is_none() {
                return Err(PresentError::InvalidTarget(DisplayId(index)));
            }
        }
        let viewport = resources.viewport();
        if !viewport.0.is_finite()
            || !viewport.1.is_finite()
            || viewport.0 < 1.0
            || viewport.1 < 1.0
            || viewport.0 >= i32::MAX as f32
            || viewport.1 >= i32::MAX as f32
        {
            return Err(PresentError::InvalidFrame);
        }
        let primary_width = (viewport.0 as u32)
            .checked_mul(self.scale)
            .ok_or(PresentError::InvalidFrame)?;
        let primary_height = (viewport.1 as u32)
            .checked_mul(self.scale)
            .ok_or(PresentError::InvalidFrame)?;
        self.frame = self
            .frame
            .checked_add(1)
            .ok_or(PresentError::InvalidFrame)?;
        self.borrowed.clear();
        // Texture lookups by zero-copy Deferred renderers. Declared before the
        // views so it outlives every resource wrapper.
        let borrowed = RefCell::new(Vec::new());
        let mut views = Vec::with_capacity(self.displays.len());
        for (index, display) in self.displays.iter_mut().enumerate() {
            let descriptor = display.descriptor;
            let renderer = &self.renderers[display.renderer.0 as usize].descriptor;
            let log = (renderer.zero_copy()
                && renderer.synchronization() == Synchronization::Deferred)
                .then_some(&borrowed)
                .filter(|_| self.deferred_zero_copy);
            let list = match descriptor.role {
                DisplayRole::Primary => {
                    if descriptor.target_ownership == TargetOwnership::CpuVisible
                        && (descriptor.width != primary_width
                            || descriptor.height != primary_height)
                    {
                        return Err(PresentError::InvalidFrame);
                    }
                    primary
                }
                DisplayRole::Auxiliary => auxiliary.ok_or(PresentError::MissingAuxiliary)?,
                _ => return Err(PresentError::InvalidDisplayDescriptor),
            };
            let native_primary = descriptor.role == DisplayRole::Primary
                && descriptor.target_ownership == TargetOwnership::DeviceOwned;
            let viewport = if native_primary {
                viewport
            } else {
                (
                    (descriptor.width / self.scale) as f32,
                    (descriptor.height / self.scale) as f32,
                )
            };
            // DrawList coordinates are integral, while native window scaling
            // may leave a fractional logical edge. Include its boundary pixel.
            let clip_width = viewport.0 as i32 + i32::from(viewport.0 > viewport.0 as i32 as f32);
            let clip_height = viewport.1 as i32 + i32::from(viewport.1 > viewport.1 as i32 as f32);
            pocket_render::validate(&list.words, DamageRect::new(0, 0, clip_width, clip_height))
                .map_err(|_| PresentError::InvalidFrame)?;
            views.push(FrameResources {
                source: resources,
                viewport,
                log,
            });
            display.moving.clear();
            let identity = display
                .driver
                .as_mut()
                .expect("validated display")
                .frame_identity()
                .map_err(|error| PresentError::Acquire(DisplayId(index), error))?;
            // Arbitrary GPU scaling has no integer mapping for damage regions.
            // Submit the whole target until a renderer-specific mapping exists.
            let identity = identity.filter(|_| {
                !native_primary
                    || viewport.0 == viewport.0 as u32 as f32
                        && viewport.1 == viewport.1 as u32 as f32
                        && descriptor.width == primary_width
                        && descriptor.height == primary_height
            });
            // The buffer that holds the presented frame has the only history of
            // a display that copies from it: this frame compares with it, and
            // replaces it in the other buffer.
            let mut copies = false;
            display.drawing = identity;
            display.history_slot = identity.map(|identity| {
                if descriptor.shown_copy {
                    match display.histories.first_mut() {
                        None => display.histories.push((identity, DamageTracker::new())),
                        Some((shown, tracker)) => {
                            copies = shown.buffer != identity.buffer
                                && shown.generation == identity.generation;
                            if !copies {
                                tracker.invalidate();
                                *shown = identity;
                            }
                        }
                    }
                    return 0;
                }
                let slot = display
                    .histories
                    .iter()
                    .position(|(known, _)| known.buffer == identity.buffer);
                if let Some(slot) = slot {
                    if display.histories[slot].0 != identity {
                        display.histories[slot].1.invalidate();
                        display.histories[slot].0 = identity;
                    }
                    slot
                } else {
                    let capacity = descriptor.effective_buffer_count();
                    if display.histories.len() == capacity {
                        display.histories.remove(0);
                    }
                    display.histories.push((identity, DamageTracker::new()));
                    display.histories.len() - 1
                }
            });
            display.damage = if let Some(slot) = display
                .history_slot
                .filter(|_| descriptor.partial_refresh && overlay.is_none())
            {
                let target = DamageTarget::new(
                    descriptor.width,
                    descriptor.height,
                    self.scale,
                    descriptor.format as u64,
                );
                let tracker = &mut display.histories[slot].1;
                let view = views.last().unwrap();
                // A display that moves retained pixels reuses content that
                // only moved: it moves those pixels before the first strip.
                let mut plan = if descriptor.retained_move {
                    tracker.prepare_with_motion(view, &list.words, target)
                } else {
                    tracker.prepare(view, &list.words, target)
                }
                .and_then(|plan| plan.with_policy(DamagePolicy::default()))
                .map_err(|_| PresentError::InvalidFrame)?;
                let scale = self.scale;
                let driver = display.driver.as_mut().expect("validated display");
                // Edges of moved pixels that a filtering scaler shows wrong.
                let mut moved_edges: Option<(DamageRect, Vec<DamageRect>)> = None;
                let mut supplied: Option<DamageRect> = None;
                if let Some(motion) = plan.motion() {
                    let moved = motion.destination;
                    let destination = Rect::new(
                        moved.x0 as u32 * scale,
                        moved.y0 as u32 * scale,
                        (moved.x1 - moved.x0) as u32 * scale,
                        (moved.y1 - moved.y0) as u32 * scale,
                    );
                    match driver.move_pixels(
                        destination,
                        motion.dx * scale as i32,
                        motion.dy * scale as i32,
                    ) {
                        // A filtering scaler showed the moved pixels beside
                        // the neighbours they had before the move, and the
                        // pixels around the destination beside what it held.
                        Ok(()) if descriptor.filtered_scaling => {
                            let screen = DamageRect::new(
                                0,
                                0,
                                (descriptor.width / scale) as i32,
                                (descriptor.height / scale) as i32,
                            );
                            supplied = Some(moved);
                            moved_edges = Some((moved, inner_edges(moved, screen)));
                        }
                        Ok(()) => supplied = Some(moved),
                        // The display left the pixels alone: repaint them.
                        Err(DisplayError::Unsupported) => plan.repaint_motion(),
                        Err(error) => return Err(PresentError::Acquire(DisplayId(index), error)),
                    }
                }
                // Rows a host overlay needs besides the frame's own damage.
                let mut extra = [Rect::new(0, 0, 0, 0); HOST_DAMAGE_RECTS];
                let count = driver.host_damage(&mut extra).min(HOST_DAMAGE_RECTS);
                for rect in &extra[..count] {
                    if rect.width == 0 || rect.height == 0 {
                        continue;
                    }
                    plan.add_region(DamageRect::new(
                        (rect.x / scale) as i32,
                        (rect.y / scale) as i32,
                        (rect.x + rect.width).div_ceil(scale) as i32,
                        (rect.y + rect.height).div_ceil(scale) as i32,
                    ));
                }
                let mut regions = plan.regions().to_vec();
                if let Some((moved, edges)) = moved_edges {
                    if regions.len() + edges.len() <= DEFAULT_DAMAGE_REGIONS {
                        // Not through the plan: it would merge the four
                        // edges into the rectangle they surround.
                        regions.extend(edges);
                    } else {
                        // One flush takes as many rectangles as a plan
                        // holds: repaint everything that moved instead.
                        plan.add_region(moved);
                        regions = plan.regions().to_vec();
                    }
                }
                let mut damage =
                    physical_damage(&regions, &descriptor, self.scale, display.strip_height)?;
                if descriptor.shown_copy && (supplied.is_some() || !damage.is_empty()) {
                    if copies {
                        copy_behind(
                            driver,
                            &display.behind,
                            supplied,
                            scale,
                            &mut damage,
                            &mut display.moving,
                        )
                        .map_err(|error| PresentError::Acquire(DisplayId(index), error))?;
                    }
                    display.changed.clear();
                    if let Some(moved) = supplied {
                        let moved = physical_damage(
                            &[moved],
                            &descriptor,
                            self.scale,
                            display.strip_height,
                        )?;
                        display.moving.extend_from_slice(&moved);
                        display.changed.extend(moved);
                    }
                    display.changed.extend_from_slice(&damage);
                }
                damage
            } else {
                if descriptor.shown_copy {
                    display.changed.clear();
                    display.changed.push(Rect::new(0, 0, descriptor.width, descriptor.height));
                }
                alloc::vec![Rect::new(0, 0, descriptor.width, descriptor.height)]
            };
            order_strips(display);
        }
        // Drop this guard before `views` on either return or unwinding. In
        // particular, zero-copy renderers may retain the resource wrapper.
        let mut frame = FrameGuard {
            coordinator: self,
            rendering: None,
            committed: false,
        };
        loop {
            let mut submitted = false;
            let mut failure = None;
            for (index, view) in views.iter().enumerate() {
                if frame.coordinator.displays[index].strips.is_empty() {
                    continue;
                }
                let list = match frame.coordinator.displays[index].descriptor.role {
                    DisplayRole::Primary => primary,
                    _ => auxiliary.expect("auxiliary validated before submission"),
                };
                match frame.submit(index, list, view) {
                    Ok(()) => {
                        if frame.coordinator.displays[index].pending.is_some() {
                            if let Some(callback) = overlay.as_mut() {
                                frame.rendering = Some(frame.coordinator.displays[index].renderer);
                                callback(DisplayId(index));
                                frame.rendering = None;
                            }
                        }
                        submitted = true;
                    }
                    Err(error) => {
                        failure = Some(error);
                        break;
                    }
                }
            }
            let completion = frame.finish_round(false);
            if let Some(error) = failure.or(completion) {
                return Err(error);
            }
            if !submitted {
                break;
            }
        }
        if let Some(error) = frame.drain_transfers() {
            return Err(error);
        }
        for (display, view) in frame.coordinator.displays.iter_mut().zip(&views) {
            let list = match display.descriptor.role {
                DisplayRole::Primary => primary,
                _ => auxiliary.unwrap(),
            };
            if let Some(slot) = display.history_slot {
                let target = DamageTarget::new(
                    display.descriptor.width,
                    display.descriptor.height,
                    frame.coordinator.scale,
                    display.descriptor.format as u64,
                );
                display.histories[slot].1.commit(view, &list.words, target);
                // A frame that changed nothing leaves the presented one up and
                // the other buffer as far behind as it was.
                if display.descriptor.shown_copy && !display.changed.is_empty() {
                    core::mem::swap(&mut display.behind, &mut display.changed);
                    display.changed.clear();
                    if let Some(identity) = display.drawing {
                        display.histories[slot].0 = identity;
                    }
                }
            }
            display.history_valid = true;
        }
        frame.committed = true;
        drop(frame);
        drop(views);
        let mut borrowed = borrowed.into_inner();
        borrowed.sort_unstable();
        borrowed.dedup();
        self.borrowed = borrowed;
        Ok(())
    }
}

impl Drop for Coordinator {
    /// Destruction completes in-flight Deferred frames before driver Drop.
    fn drop(&mut self) {
        let _ = self.complete();
    }
}

struct FrameResources<'a> {
    source: &'a dyn RenderResources,
    viewport: (f32, f32),
    log: Option<&'a RefCell<Vec<i32>>>,
}

impl RenderResources for FrameResources<'_> {
    fn viewport(&self) -> (f32, f32) {
        self.viewport
    }
    fn raster_revision(&self) -> u64 {
        self.source.raster_revision()
    }
    fn resource_revision(&self) -> u64 {
        self.source.resource_revision()
    }
    fn texture(&self, handle: i32) -> Option<TexView<'_>> {
        let view = self.source.texture(handle);
        if let (Some(_), Some(log)) = (view.as_ref(), self.log) {
            if let Ok(mut log) = log.try_borrow_mut() {
                log.push(handle);
            }
        }
        view
    }
    fn font_atlas(&self, slot: u8) -> Option<FontView<'_>> {
        self.source.font_atlas(slot)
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

struct FrameGuard<'a> {
    coordinator: &'a mut Coordinator,
    // A render or wait may unwind without a terminal result. Destroy that
    // renderer before the caller's frame can unwind.
    rendering: Option<RendererId>,
    committed: bool,
}

impl FrameGuard<'_> {
    fn submit(
        &mut self,
        index: usize,
        list: &DrawList,
        resources: &dyn RenderResources,
    ) -> Result<(), PresentError> {
        let display = &mut self.coordinator.displays[index];
        let renderer = &mut self.coordinator.renderers[display.renderer.0 as usize];
        let descriptor = display.descriptor;
        let id = DisplayId(index);
        let Some(top) = display.strips.pop() else {
            return Ok(());
        };
        let region = Rect::new(
            0,
            top,
            descriptor.width,
            display.strip_height.min(descriptor.height - top),
        );
        let damage: Box<[Rect]> = display
            .damage
            .iter()
            .filter_map(|damage| intersect(*damage, region))
            .collect();
        if damage.is_empty() {
            return Ok(());
        }
        // Keep the descriptor storage in the coordinator before invoking a
        // driver. If render panics after retaining it, FrameGuard destroys the
        // renderer before this allocation can be released.
        display.acquired_damage = Some(damage);
        let target = display
            .driver
            .as_mut()
            .ok_or(PresentError::InvalidTarget(id))?
            .acquire(region)
            .map_err(|error| PresentError::Acquire(id, error))?;
        if target.region() != region
            || target.ownership() != descriptor.target_ownership
            || target.format() != descriptor.format
            || !renderer.descriptor.accepts(&target)
        {
            return Err(PresentError::InvalidTarget(id));
        }
        if let Target::CpuVisible(surface) = &target {
            if surface.stride_bytes() != descriptor.stride_bytes
                || surface.pixels().len() > display.reserved_bytes
            {
                return Err(PresentError::InvalidTarget(id));
            }
        }
        let mut input = FrameInput::new(
            list,
            resources,
            display.acquired_damage.as_ref().unwrap(),
            target,
        )
        .in_frame(self.coordinator.frame);
        let deferred = renderer.descriptor.synchronization() == Synchronization::Deferred;
        // A Deferred submission outlives this call: it borrows texture storage
        // only when the caller keeps that storage until retirement.
        let zero_copy =
            renderer.descriptor.zero_copy() && (!deferred || self.coordinator.deferred_zero_copy);
        self.rendering = Some(display.renderer);
        let result = renderer
            .driver
            .as_mut()
            .ok_or(PresentError::InvalidRenderer)?
            .render(&mut input, zero_copy);
        self.rendering = None;
        let submission = result.map_err(|error| PresentError::Render(id, error))?;
        display.pending = Some(Pending {
            submission,
            render_waited: false,
            display_in_call: false,
            damage: display.acquired_damage.take().unwrap(),
            token: None,
            defer: deferred,
            zero_copy,
        });
        Ok(())
    }

    fn finish_round(&mut self, unwinding: bool) -> Option<PresentError> {
        let mut failure = None;
        let frame = self.coordinator.frame;
        for index in (0..self.coordinator.displays.len()).rev() {
            let display = &mut self.coordinator.displays[index];
            let Some(pending) = display.pending.as_mut() else {
                continue;
            };
            let renderer = &mut self.coordinator.renderers[display.renderer.0 as usize];
            let id = DisplayId(index);
            if pending.defer && !unwinding {
                // The next present completes this frame. A queued flush is
                // ordered after the rendering on the device, so it may start
                // before the renderer wait.
                let mut flush_failed = false;
                if display.descriptor.queued_flush {
                    pending.display_in_call = true;
                    let driver = display.driver.as_mut().expect("registered display");
                    match driver.flush(&pending.damage) {
                        Ok(token) => pending.token = Some(token),
                        Err(error) => {
                            failure.get_or_insert(PresentError::Flush(id, error));
                            flush_failed = true;
                        }
                    }
                    pending.display_in_call = false;
                }
                if !flush_failed {
                    let mut pending = display.pending.take().expect("pending submission");
                    pending.defer = false;
                    display.deferred = Some(Deferred { frame, pending });
                    continue;
                }
                // The failed flush stopped its transfer. Complete the
                // submission here: renderer wait, then retirement.
                pending.defer = false;
                display.invalidate();
            }
            let pending = display.pending.as_mut().expect("pending submission");
            let rendered = if pending.render_waited {
                false // A prior unwinding wait/flush never permits another flush.
            } else {
                self.rendering = Some(display.renderer);
                let result = renderer
                    .driver
                    .as_mut()
                    .expect("registered renderer")
                    .wait(&*pending.submission);
                self.rendering = None;
                pending.render_waited = true;
                match result {
                    Ok(()) => true,
                    Err(error) => {
                        failure.get_or_insert(PresentError::RenderWait(id, error));
                        display.invalidate();
                        false
                    }
                }
            };
            let pending = display.pending.as_mut().expect("pending submission");
            if pending.display_in_call {
                // A display callback panicked before returning a terminal
                // result. Its token may have been consumed. Driver destruction
                // must stop device access; do that before renderer retirement.
                // The disabled display rejects subsequent acquisitions.
                drop(display.driver.take());
            } else if rendered && !unwinding && pending.token.is_none() {
                pending.display_in_call = true;
                let driver = display.driver.as_mut().expect("registered display");
                let result = driver.flush(&pending.damage);
                pending.display_in_call = false;
                match result {
                    Ok(token) => {
                        pending.token = Some(token);
                    }
                    Err(error) => {
                        failure.get_or_insert(PresentError::Flush(id, error));
                        display.invalidate();
                    }
                }
            }
            let pending = display.pending.as_mut().expect("pending submission");
            if pending.token.is_some() {
                display
                    .transfers
                    .push_back(display.pending.take().expect("pending submission"));
                let pipeline = display.descriptor.pipelined_acquire
                    && display.strip_height < display.descriptor.height;
                if !pipeline || display.transfers.len() >= 2 || unwinding {
                    if let Some(error) = finish_transfer(display, renderer, id) {
                        failure.get_or_insert(error);
                    }
                }
                continue;
            }
            // Both wait outcomes are terminal; success is not required for
            // retirement. A failed flush also guarantees terminal device work.
            let pending = display.pending.take().expect("pending submission");
            renderer
                .driver
                .as_mut()
                .expect("registered renderer")
                .retire(pending.submission);
        }
        failure
    }
    fn drain_transfers(&mut self) -> Option<PresentError> {
        let mut failure = None;
        for index in (0..self.coordinator.displays.len()).rev() {
            let display = &mut self.coordinator.displays[index];
            let renderer = &mut self.coordinator.renderers[display.renderer.0 as usize];
            while !display.transfers.is_empty() {
                if let Some(error) = finish_transfer(display, renderer, DisplayId(index)) {
                    failure.get_or_insert(error);
                }
            }
        }
        failure
    }
}

impl Drop for FrameGuard<'_> {
    fn drop(&mut self) {
        if !self.committed {
            self.coordinator.invalidate();
            // A failed or unwinding presentation leaves no Deferred work.
            for display in &mut self.coordinator.displays {
                if let Some(deferred) = display.deferred.take() {
                    display.pending = Some(deferred.pending);
                }
            }
        }
        if let Some(id) = self.rendering.take() {
            self.drain_transfers();
            // Drop stops all hardware, including submissions already returned
            // for other displays and the current call without a token. Only
            // then may submission destructors and display storage be released.
            drop(self.coordinator.renderers[id.0 as usize].driver.take());
            for display in &mut self.coordinator.displays {
                if display.renderer == id {
                    drop(display.pending.take());
                    drop(display.driver.take());
                    display.history_valid = false;
                }
            }
        }
        self.finish_round(true);
        self.drain_transfers();
    }
}

fn finish_transfer(
    display: &mut RegisteredDisplay,
    renderer: &mut RegisteredRenderer,
    id: DisplayId,
) -> Option<PresentError> {
    let pending = display
        .transfers
        .front_mut()
        .expect("pending display transfer");
    let mut failure = None;
    if pending.display_in_call {
        // An unwinding native wait consumed its token. Driver Drop drains all
        // device access before any corresponding renderer resource is retired.
        drop(display.driver.take());
    } else if let Some(driver) = display.driver.as_mut() {
        pending.display_in_call = true;
        let token = pending.token.take().expect("display token");
        let result = driver.wait(token);
        pending.display_in_call = false;
        if let Err(error) = result {
            failure = Some(PresentError::DisplayWait(id, error));
            display.invalidate();
        }
    }
    let pending = display.transfers.pop_front().unwrap();
    renderer
        .driver
        .as_mut()
        .expect("registered renderer")
        .retire(pending.submission);
    failure
}

fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let right = (a.x + a.width).min(b.x + b.width);
    let bottom = (a.y + a.height).min(b.y + b.height);
    (x < right && y < bottom).then(|| Rect::new(x, y, right - x, bottom - y))
}
/// The one-pixel edges of `moved` that have a neighbour on the screen.
fn inner_edges(moved: DamageRect, screen: DamageRect) -> Vec<DamageRect> {
    [
        (moved.x0 > screen.x0).then(|| DamageRect::new(moved.x0, moved.y0, moved.x0 + 1, moved.y1)),
        (moved.x1 < screen.x1).then(|| DamageRect::new(moved.x1 - 1, moved.y0, moved.x1, moved.y1)),
        (moved.y0 > screen.y0).then(|| DamageRect::new(moved.x0, moved.y0, moved.x1, moved.y0 + 1)),
        (moved.y1 < screen.y1).then(|| DamageRect::new(moved.x0, moved.y1 - 1, moved.x1, moved.y1)),
    ]
    .into_iter()
    .flatten()
    .filter(|edge| !edge.is_empty())
    .collect()
}

/// Logical damage as the physical rectangles the display flushes: aligned to
/// its refresh quantum, and for a filtering scaler grown by the pixel on
/// every side whose shown value depends on the change. Strips are flushed
/// and filtered one at a time, so a change at a strip's first or last row
/// reaches no row of the next strip. The rectangles are disjoint and ordered
/// by row, then column (`disjoint`).
fn physical_damage(
    regions: &[DamageRect],
    display: &DisplayDescriptor,
    scale: u32,
    strip_height: u32,
) -> Result<Vec<Rect>, PresentError> {
    let quantum = |a: u32, b: u32| {
        (a / gcd(a, b))
            .checked_mul(b)
            .ok_or(PresentError::InvalidDisplayDescriptor)
    };
    let xq = quantum(display.refresh_granularity[0], display.window_alignment[0])?;
    let yq = quantum(display.refresh_granularity[1], display.window_alignment[1])?;
    let up = |value: u64, step: u32, maximum: u32| {
        value
            .div_ceil(step as u64)
            .saturating_mul(step as u64)
            .min(maximum as u64) as u32
    };
    let reach = u64::from(display.filtered_scaling);
    let strip = u64::from(strip_height.max(1));
    Ok(regions
        .iter()
        .map(|r| {
            let x0 = (r.x0.max(0) as u64 * scale as u64).saturating_sub(reach);
            let x1 = r.x1.max(0) as u64 * scale as u64 + reach;
            let mut y0 = r.y0.max(0) as u64 * scale as u64;
            let mut y1 = r.y1.max(0) as u64 * scale as u64;
            y0 -= reach.min(y0 % strip);
            if !y1.is_multiple_of(strip) {
                y1 += reach.min(strip - y1 % strip);
            }
            let x = (x0 / xq as u64 * xq as u64) as u32;
            let y = (y0 / yq as u64 * yq as u64) as u32;
            let right = up(x1, xq, display.width);
            let bottom = up(y1, yq, display.height);
            Rect::new(x, y, right - x, bottom - y)
        })
        .collect::<Vec<_>>())
    .map(disjoint)
}

/// Bring the buffer a `shown_copy` display draws up to the presented frame
/// where neither the moved rectangle nor this frame's damage does: copies of
/// `behind`, or damage where the display declines one.
fn copy_behind(
    driver: &mut Box<dyn ErasedDisplay>,
    behind: &[Rect],
    moved: Option<DamageRect>,
    scale: u32,
    damage: &mut Vec<Rect>,
    moving: &mut Vec<Rect>,
) -> Result<(), DisplayError> {
    let edges = |r: &Rect| {
        DamageRect::new(r.x as i32, r.y as i32, (r.x + r.width) as i32, (r.y + r.height) as i32)
    };
    let scale = scale as i32;
    let moved = moved.map_or(DamageRect::empty(), |r| {
        DamageRect::new(r.x0 * scale, r.y0 * scale, r.x1 * scale, r.y1 * scale)
    });
    let painted = damage.len();
    for rect in behind {
        for piece in edges(rect).subtract(moved) {
            if piece.is_empty()
                || damage[..painted].iter().any(|d| edges(d).intersect(piece) == piece)
            {
                continue;
            }
            let copy = Rect::new(
                piece.x0 as u32,
                piece.y0 as u32,
                (piece.x1 - piece.x0) as u32,
                (piece.y1 - piece.y0) as u32,
            );
            match driver.move_pixels(copy, 0, 0) {
                Ok(()) => moving.push(copy),
                Err(DisplayError::Unsupported) => {
                    damage.push(*rect);
                    break;
                }
                Err(error) => return Err(error),
            }
        }
    }
    if damage.len() > painted {
        *damage = disjoint(core::mem::take(damage));
        // One flush takes as many rectangles as a plan holds.
        if damage.len() > DEFAULT_DAMAGE_REGIONS {
            let bounds = damage.iter().fold(DamageRect::empty(), |all, r| all.union(edges(r)));
            *damage = alloc::vec![Rect::new(
                bounds.x0 as u32,
                bounds.y0 as u32,
                (bounds.x1 - bounds.x0) as u32,
                (bounds.y1 - bounds.y0) as u32,
            )];
        }
    }
    Ok(())
}

/// The order in which a frame visits a display's strips: from the top down.
/// While a display brings pixels into the frame by itself, a strip that
/// repaints some of them waits until they are there. Those strips go last,
/// the ones that repaint the fewest first, and the wait is spent on the rest.
fn order_strips(display: &mut RegisteredDisplay) {
    let RegisteredDisplay { strips, moving, damage, descriptor, strip_height, .. } = display;
    strips.clear();
    strips.extend((0..descriptor.height).step_by((*strip_height).max(1) as usize).rev());
    if moving.is_empty() {
        return;
    }
    let area = |r: Rect| r.width as u64 * r.height as u64;
    let waits = |top: u32| -> u64 {
        let strip = Rect::new(0, top, descriptor.width, (*strip_height).min(descriptor.height - top));
        damage
            .iter()
            .filter_map(|r| intersect(*r, strip))
            .flat_map(|r| moving.iter().filter_map(move |m| intersect(*m, r)))
            .map(area)
            .sum()
    };
    strips.sort_by_cached_key(|top| core::cmp::Reverse(waits(*top)));
}

/// Rectangles that cover the same pixels as `rects`, without overlap, ordered
/// by row, then column. Alignment makes distinct changes cover the same
/// pixels: on a display whose window spans its width, two changes side by
/// side become the same rows twice. A renderer would draw those rows once
/// per rectangle, and a display that transfers rows in order rejects them.
///
/// Two rectangles that overlap become their bounding rectangle, which covers
/// pixels neither held when their spans differ on both axes. Two that touch
/// with the same span on the other axis become one, which covers no more.
fn disjoint(mut rects: Vec<Rect>) -> Vec<Rect> {
    rects.retain(|r| r.width != 0 && r.height != 0);
    let end = |start: u32, length: u32| start as u64 + length as u64;
    let joins = |a: &Rect, b: &Rect| {
        let (ax1, ay1) = (end(a.x, a.width), end(a.y, a.height));
        let (bx1, by1) = (end(b.x, b.width), end(b.y, b.height));
        let overlap = (a.x as u64) < bx1 && (b.x as u64) < ax1 && (a.y as u64) < by1 && (b.y as u64) < ay1;
        let stacked = a.x == b.x && ax1 == bx1 && (a.y as u64) <= by1 && (b.y as u64) <= ay1;
        let abreast = a.y == b.y && ay1 == by1 && (a.x as u64) <= bx1 && (b.x as u64) <= ax1;
        overlap || stacked || abreast
    };
    let mut i = 0;
    while i < rects.len() {
        let mut grown = false;
        let mut j = i + 1;
        while j < rects.len() {
            if joins(&rects[i], &rects[j]) {
                let (a, b) = (rects[i], rects.swap_remove(j));
                let (x, y) = (a.x.min(b.x), a.y.min(b.y));
                let right = end(a.x, a.width).max(end(b.x, b.width));
                let bottom = end(a.y, a.height).max(end(b.y, b.height));
                rects[i] = Rect::new(x, y, (right - x as u64) as u32, (bottom - y as u64) as u32);
                grown = true;
            } else {
                j += 1;
            }
        }
        // A grown rectangle may reach one that an earlier pass kept apart.
        i = if grown { 0 } else { i + 1 };
    }
    rects.sort_unstable_by_key(|r| (r.y, r.x));
    rects
}

fn validate_display(display: &DisplayDescriptor, scale: u32) -> Result<(), PresentError> {
    let row_bytes = display
        .format
        .row_bytes(display.width)
        .ok_or(PresentError::InvalidDisplayDescriptor)?;
    if display.width == 0
        || display.height == 0
        || display.width > i32::MAX as u32
        || display.height > i32::MAX as u32
        || display.target_ownership == TargetOwnership::CpuVisible
            && (!display.width.is_multiple_of(scale) || !display.height.is_multiple_of(scale))
        || display.stride_bytes < row_bytes
        || display
            .stride_bytes
            .checked_mul(display.height as usize)
            .is_none()
        || display.refresh_granularity.contains(&0)
        || display.window_alignment.contains(&0)
        || display.double_buffered && display.buffer_count == 1
        || display.pipelined_acquire
            && (display.effective_buffer_count() < 2
                || !display.device_frame_storage
                || display.target_ownership != TargetOwnership::CpuVisible)
        || display.queued_flush && display.target_ownership != TargetOwnership::DeviceOwned
        || display.retained_move && (!display.device_frame_storage || !display.partial_refresh)
        || display.shown_copy && (!display.retained_move || display.effective_buffer_count() != 2)
        || display.filtered_scaling && !display.device_scaling
    {
        return Err(PresentError::InvalidDisplayDescriptor);
    }
    Ok(())
}

struct BufferPlan {
    rows: u32,
    bytes: usize,
    quantum: u32,
    row_cost: usize,
}

fn budget_plans(
    displays: &[DisplayDescriptor],
    budget: usize,
) -> Result<Vec<BufferPlan>, PresentError> {
    let mut plans = Vec::with_capacity(displays.len());
    let mut used = 0usize;
    for display in displays {
        if display.target_ownership == TargetOwnership::DeviceOwned {
            plans.push(BufferPlan {
                rows: display.height,
                bytes: 0,
                quantum: 1,
                row_cost: 0,
            });
            continue;
        }
        let a = display.refresh_granularity[1];
        let b = display.window_alignment[1];
        let quantum = (a / gcd(a, b))
            .checked_mul(b)
            .ok_or(PresentError::InvalidDisplayDescriptor)?;
        let rows = if display.device_frame_storage {
            quantum.min(display.height)
        } else {
            display.height
        };
        let row_cost = display
            .stride_bytes
            .checked_mul(display.effective_buffer_count())
            .ok_or(PresentError::BudgetExceeded)?;
        let bytes = row_cost
            .checked_mul(rows as usize)
            .ok_or(PresentError::BudgetExceeded)?;
        used = used
            .checked_add(bytes)
            .ok_or(PresentError::BudgetExceeded)?;
        plans.push(BufferPlan {
            rows,
            bytes,
            quantum,
            row_cost,
        });
    }
    let mut remaining = budget
        .checked_sub(used)
        .ok_or(PresentError::BudgetExceeded)?;
    for (display, plan) in displays.iter().zip(&mut plans) {
        if plan.row_cost == 0 || plan.rows == display.height {
            continue;
        }
        let affordable = (remaining / plan.row_cost)
            .saturating_add(plan.rows as usize)
            .min(display.height as usize) as u32;
        let rows = if affordable == display.height {
            affordable
        } else {
            affordable / plan.quantum * plan.quantum
        };
        let added = (rows - plan.rows) as usize * plan.row_cost;
        plan.rows = rows;
        plan.bytes += added;
        remaining -= added;
    }
    Ok(plans)
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let remainder = a % b;
        a = b;
        b = remainder;
    }
    a
}
