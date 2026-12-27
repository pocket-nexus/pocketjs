//! An application instance owns the UI, package, guest and driver registration.
//! No platform I/O or script engine is selected by this crate.
#![no_std]
extern crate alloc;
#[cfg(test)]
extern crate std;

pub mod abi;
mod assets;
mod config;
pub mod coordinator;
pub mod generated_ops;
mod guest;
pub mod input;
pub mod timing;
pub use alloc::borrow::Cow;
pub use config::{Profile, RuntimeConfig, PROFILE_ID_MAX_BYTES};
pub use guest::*;
pub use pocket_drivers::InputClasses;
pub use pocket_package;
pub use pocket_package::Timing;
pub use coordinator::{DisplayId, RendererId};

use alloc::{boxed::Box, rc::Rc, vec::Vec};
use core::cell::{Cell, Ref, RefCell, RefMut};
use pocket_drivers::{
    DisplayOutput, DisplayRole, InputFrameBuilder, InputSource, PackageSource, Renderer,
};
use pocket_package::source::LoadedPackage;
use coordinator::{Coordinator, PresentError};
pub use pocketjs_core::system_font::FontRequest;
use pocketjs_core::Ui;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum RuntimeError {
    InvalidArgument,
    UnsupportedOperation,
    InvalidConfiguration,
    ProfileMismatch,
    BindingGenerationMismatch,
    InvalidState,
    Busy,
    MissingPackage,
    MissingGuest,
    MissingDisplay,
    MissingInput,
    Package(pocket_package::source::LoadError),
    InvalidAssets,
    InvalidInput,
    Guest,
    Presentation(PresentError),
}
impl From<PresentError> for RuntimeError {
    fn from(error: PresentError) -> Self {
        Self::Presentation(error)
    }
}

#[derive(Clone, Copy, Debug)]
pub enum OpArg<'a> {
    Integer(i64),
    Real(f64),
    Bytes(&'a [u8]),
}
#[derive(Debug, PartialEq)]
pub enum OpResult {
    None,
    Integer(i64),
    Real(f64),
    Bytes(Vec<u8>),
}

pub trait OpProvider {
    fn supports_op(&self, op: u16) -> bool;
    fn dispatch(
        &mut self,
        ui: &mut Ui,
        op: u16,
        args: &[OpArg<'_>],
    ) -> Result<OpResult, RuntimeError>;
}

/// State shared with guest callbacks. `Runtime::present` borrows it while it
/// draws and submits a frame, and dispatch returns Busy during that call. The
/// borrow ends when present returns, also while a Deferred frame is in flight.
pub struct CoreState {
    pub ui: Ui,
    pub epoch: u64,
    providers: Vec<Box<dyn OpProvider>>,
    physics: bool,
}
impl CoreState {
    pub fn new(ui: Ui) -> Self {
        Self {
            ui,
            epoch: 1,
            providers: Vec::new(),
            physics: false,
        }
    }
    pub fn mutated(&mut self) {
        self.epoch = self.epoch.wrapping_add(1);
    }
}
impl core::ops::Deref for CoreState {
    type Target = Ui;
    fn deref(&self) -> &Ui {
        &self.ui
    }
}
impl core::ops::DerefMut for CoreState {
    fn deref_mut(&mut self) -> &mut Ui {
        self.mutated();
        &mut self.ui
    }
}

#[derive(Clone)]
pub struct OpContext {
    state: Rc<RefCell<CoreState>>,
    active: Rc<Cell<bool>>,
    package: Rc<RefCell<Option<PackageAssets>>>,
}
enum PackageAssets {
    Admitted(Rc<LoadedPackage>),
    Embedded(Rc<[u8]>),
}
/// The admitted package's pak as the storage its font atlases read in place
/// (`pocketjs_core::text::Coverage`); the package lives while they do.
struct AdmittedPak(Rc<LoadedPackage>);
impl AsRef<[u8]> for AdmittedPak {
    fn as_ref(&self) -> &[u8] {
        self.0.pak()
    }
}
/// An embedded pack as that storage.
struct EmbeddedPak(Rc<[u8]>);
impl AsRef<[u8]> for EmbeddedPak {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}
impl PackageAssets {
    fn pak(&self) -> &[u8] {
        match self {
            Self::Admitted(package) => package.pak(),
            Self::Embedded(pak) => pak,
        }
    }
}
impl OpContext {
    pub fn from_ui(ui: Ui) -> Self {
        Self {
            state: Rc::new(RefCell::new(CoreState::new(ui))),
            active: Rc::new(Cell::new(true)),
            package: Rc::new(RefCell::new(None)),
        }
    }
    pub fn core(&self) -> Result<Ref<'_, CoreState>, RuntimeError> {
        if !self.active.get() {
            return Err(RuntimeError::InvalidState);
        }
        self.state.try_borrow().map_err(|_| RuntimeError::Busy)
    }
    pub fn core_mut(&self) -> Result<RefMut<'_, CoreState>, RuntimeError> {
        if !self.active.get() {
            return Err(RuntimeError::InvalidState);
        }
        self.state.try_borrow_mut().map_err(|_| RuntimeError::Busy)
    }
    /// Install an embedded asset pack for an embedding that owns admission and
    /// guest lifecycle. Full Runtime instances load assets from PackageSource.
    /// Validation completes before any core asset changes; tile loads retain
    /// an owned copy of this pack. Mount guest metadata after this call.
    pub fn install_assets(&self, pak: &[u8]) -> Result<AssetRegistry, RuntimeError> {
        if !self.active.get() {
            return Err(RuntimeError::InvalidState);
        }
        let mut state = self.core_mut()?;
        let shared: Rc<[u8]> = Rc::from(pak);
        let registry = assets::install(
            &mut state.ui,
            &shared,
            Some(Rc::new(EmbeddedPak(shared.clone()))),
        )?;
        state.mutated();
        *self.package.borrow_mut() = Some(PackageAssets::Embedded(shared));
        Ok(registry)
    }
    /// Enable physics operations for a low-level embedding. Full Runtime boot
    /// replaces this setting with the admitted package's feature declaration.
    /// Enabling requires a physics engine installed in the core
    /// (`Ui::set_physics`); without one this returns `UnsupportedOperation`.
    pub fn set_physics_enabled(&self, enabled: bool) -> Result<(), RuntimeError> {
        let mut state = self.core_mut()?;
        if enabled && !state.ui.has_physics() {
            return Err(RuntimeError::UnsupportedOperation);
        }
        state.physics = enabled;
        Ok(())
    }
    /// Register a provider before mounting generated guest bindings. Runtime
    /// additionally enforces its configuring/boot lifecycle around this call.
    pub fn add_provider(&self, provider: Box<dyn OpProvider>) -> Result<(), RuntimeError> {
        if !self.active.get() {
            return Err(RuntimeError::InvalidState);
        }
        let mut state = self.core_mut()?;
        let mut count = 0;
        for operation in generated_ops::OP_DESCRIPTORS {
            if provider.supports_op(operation.id) {
                if matches!(operation.provider, "core" | "package")
                    || state.providers.iter().any(|p| p.supports_op(operation.id))
                {
                    return Err(RuntimeError::InvalidArgument);
                }
                count += 1;
            }
        }
        if count == 0 {
            return Err(RuntimeError::InvalidArgument);
        }
        state.providers.push(provider);
        Ok(())
    }
    pub fn supports_op(&self, op: u16) -> bool {
        self.core()
            .map(|state| self.supported(&state, op))
            .unwrap_or(false)
    }
    fn supported(&self, state: &CoreState, op: u16) -> bool {
        if !self.active.get() {
            return false;
        }
        if op == 23 {
            return self.package.borrow().is_some();
        }
        if (op == 45 || op == 46) && state.ui.auxiliary_viewport().is_none() {
            return false;
        }
        if (52..=56).contains(&op) && !state.physics {
            return false;
        }
        generated_ops::supports_core_op(op)
            || state
                .providers
                .iter()
                .any(|provider| provider.supports_op(op))
    }
    pub fn dispatch(&self, op: u16, args: &[OpArg<'_>]) -> Result<OpResult, RuntimeError> {
        if !self.active.get() {
            return Err(RuntimeError::UnsupportedOperation);
        }
        let mut state = self.core_mut()?;
        if !self.supported(&state, op) {
            return Err(RuntimeError::UnsupportedOperation);
        }
        generated_ops::validate_args(op, args)?;
        state.mutated();
        if op == 23 {
            let [OpArg::Bytes(key), OpArg::Integer(index)] = args else {
                return Err(RuntimeError::InvalidArgument);
            };
            let key = core::str::from_utf8(key).map_err(|_| RuntimeError::InvalidArgument)?;
            let package = self.package.borrow();
            let package = package.as_ref().ok_or(RuntimeError::MissingPackage)?;
            let handle = match pocket_package::pak::find(package.pak(), key) {
                Some(blob) if *index >= 0 => state.ui.upload_tileset_tile(blob, *index as u32),
                _ => -1,
            };
            return Ok(OpResult::Integer(handle as i64));
        }
        if generated_ops::supports_core_op(op) {
            return generated_ops::dispatch(&mut state.ui, op, args);
        }
        let CoreState { ui, providers, .. } = &mut *state;
        providers
            .iter_mut()
            .find(|p| p.supports_op(op))
            .ok_or(RuntimeError::UnsupportedOperation)?
            .dispatch(ui, op, args)
    }
}

/// Evaluate the admitted program: its bytecode when the guest's engine reads
/// it, its source otherwise. A guest without the bytecode's engine answers
/// `UnsupportedOperation` before running anything, so the source is a whole
/// fallback; any other error stands, as the realm may have run.
fn evaluate_package(guest: &mut dyn Guest, package: &LoadedPackage) -> Result<(), RuntimeError> {
    if let Some(envelope) = package.bytecode() {
        match guest.evaluate_bytecode(envelope) {
            Err(RuntimeError::UnsupportedOperation) if !package.javascript().is_empty() => {}
            result => return result,
        }
    }
    if package.javascript().is_empty() {
        return Err(RuntimeError::UnsupportedOperation);
    }
    guest.evaluate(package.javascript())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Configuring,
    Running,
    Failed,
    Stopped,
}
pub struct Runtime {
    config: RuntimeConfig,
    profile: Profile,
    ops: OpContext,
    source: Option<Box<dyn PackageSource>>,
    package: Option<Rc<LoadedPackage>>,
    guest: Option<Box<dyn Guest>>,
    guest_initialized: bool,
    inputs: Vec<Box<dyn InputSource>>,
    input: InputFrameBuilder,
    encoder: input::InputEncoder,
    presenter: Coordinator,
    state: State,
    native_assets: bool,
    pending_frame: bool,
    embedded_viewport: bool,
    timing: Option<Timing>,
    font_request: Option<FontRequestFn>,
}
/// Takes a character the system font lacks to whatever reads the larger pack.
pub type FontRequestFn = Box<dyn FnMut(FontRequest)>;
impl Runtime {
    pub fn new(config: RuntimeConfig) -> Result<Self, RuntimeError> {
        config.validate()?;
        let profile = config.profile.clone();
        let logical = profile.logical_viewports[0];
        let mut ui = Ui::new_with_raster_density(profile.density);
        ui.set_viewport(logical[0] as f32, logical[1] as f32);
        // The core rate is the admitted package's, set at boot before any tick.
        if let Some(aux) = profile.auxiliary_logical.first() {
            ui.create_auxiliary_surface(aux[0] as f32, aux[1] as f32);
        }
        // Output ownership is known after registration. CPU scale is selected
        // from admitted logical and registered physical sizes at boot.
        let mut presenter = Coordinator::new(1, config.frame_buffer_budget)?;
        // SAFETY: every present passes this instance's Ui while holding its
        // borrow, and `track_textures` pins each reported handle before that
        // borrow ends. The Ui moves pinned storage aside instead of freeing or
        // writing it, releases it only for frames `retired_frame` reports,
        // and leaks it if the Ui is dropped or replaced while pinned.
        unsafe { presenter.enable_deferred_zero_copy() };
        Ok(Self {
            config,
            profile,
            ops: OpContext::from_ui(ui),
            source: None,
            package: None,
            guest: None,
            guest_initialized: false,
            inputs: Vec::new(),
            input: InputFrameBuilder::new(),
            encoder: input::InputEncoder::new(),
            presenter,
            state: State::Configuring,
            native_assets: true,
            pending_frame: false,
            embedded_viewport: false,
            timing: None,
            font_request: None,
        })
    }
    /// The booted package's tick rate and the cadence it is presented at;
    /// None before boot. Programs schedule one `tick` (or `advance` and
    /// `present`) per cadence period.
    pub fn timing(&self) -> Option<Timing> {
        self.timing
    }
    /// Set the core rate before the first tick and record the cadence.
    fn start_clock(&mut self, timing: Timing) -> Result<(), RuntimeError> {
        if !self.ops.core_mut()?.ui.set_tick_rate(timing.tick_hz) {
            return Err(RuntimeError::InvalidState);
        }
        self.timing = Some(timing);
        Ok(())
    }
    pub fn op_context(&self) -> OpContext {
        self.ops.clone()
    }
    fn configuring(&self) -> Result<(), RuntimeError> {
        if self.state == State::Configuring {
            Ok(())
        } else {
            Err(RuntimeError::InvalidState)
        }
    }
    pub fn set_package_source(
        &mut self,
        source: Box<dyn PackageSource>,
    ) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.source = Some(source);
        Ok(())
    }
    pub fn set_guest(&mut self, guest: Box<dyn Guest>) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.guest = Some(guest);
        Ok(())
    }
    /// Install the physics engine (`pocket-physics`) before boot. A package
    /// or AOT artifact that requests `ui.physics` is admitted only after this
    /// call; without it ops 52..56 stay unsupported.
    pub fn set_physics(
        &mut self,
        physics: Box<dyn pocketjs_core::Physics>,
    ) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.ops.core_mut()?.ui.set_physics(physics);
        Ok(())
    }
    pub fn set_native_asset_loading(&mut self, enabled: bool) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.native_assets = enabled;
        Ok(())
    }
    /// Decoded bytes of package textures the core keeps past a tick
    /// (`Ui::set_texture_budget`); zero keeps every texture.
    pub fn set_texture_budget(&mut self, bytes: usize) -> Result<(), RuntimeError> {
        self.ops.core_mut()?.ui.set_texture_budget(bytes);
        Ok(())
    }
    /// Draw every character an application's own fonts lack from this font
    /// pack, read in place (`Ui::set_system_font`).
    pub fn set_system_font(&mut self, pack: Rc<dyn AsRef<[u8]>>) -> Result<(), RuntimeError> {
        if !self.ops.core_mut()?.ui.set_system_font(pack) {
            return Err(RuntimeError::InvalidArgument);
        }
        self.font_request = None;
        Ok(())
    }
    /// Have `request` called, inside a present, for each character of a drawn
    /// text that the system font lacks; `answer_font_request` answers it.
    /// `None`: there is no larger pack to read.
    pub fn set_font_request(&mut self, request: Option<FontRequestFn>) -> Result<(), RuntimeError> {
        let mut core = self.ops.core_mut()?;
        core.ui.set_system_font_extension(request.is_some());
        self.font_request = request;
        Ok(())
    }
    pub fn answer_font_request(
        &mut self,
        request: FontRequest,
        record: Option<&[u8]>,
    ) -> Result<(), RuntimeError> {
        self.ops.core_mut()?.ui.answer_font_request(request, record);
        Ok(())
    }
    /// Let an embedding program manage its presentation target dimensions.
    /// This opt-in must precede boot. Package hash and logical viewport admission
    /// still use the compiled profile; CPU targets still require integer scaling.
    pub fn allow_embedded_viewport_changes(&mut self) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.embedded_viewport = true;
        Ok(())
    }
    /// Resize an opted-in raw-JavaScript embedding. The program must first
    /// prepare its display storage and descriptors for `physical`. On error it
    /// must restore those descriptors. This does not admit a different package.
    pub fn resize_embedded(
        &mut self,
        logical: [u32; 2],
        physical: [u32; 2],
    ) -> Result<(), RuntimeError> {
        if self.state != State::Running
            || !self.embedded_viewport
            || logical.contains(&0)
            || logical.iter().any(|v| *v > 32000)
        {
            return Err(RuntimeError::InvalidState);
        }
        let scale = physical[0] / logical[0];
        if !(1..=4).contains(&scale) || physical != [logical[0] * scale, logical[1] * scale] {
            return Err(RuntimeError::InvalidArgument);
        }
        let mut core = self.ops.core_mut()?;
        let refreshed = self.presenter.refresh_displays(scale, physical);
        track_textures(&self.presenter, &mut core.ui);
        refreshed?;
        core.ui.set_viewport(logical[0] as f32, logical[1] as f32);
        core.mutated();
        self.profile.viewport = physical;
        self.profile.logical_viewports.to_mut()[0] = logical;
        Ok(())
    }
    pub fn add_input_source(&mut self, input: Box<dyn InputSource>) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.inputs.push(input);
        Ok(())
    }

    /// Resize a native GPU embedding's presentation target while keeping the
    /// application's logical viewport. The program prepares display descriptors
    /// first and restores them on failure. CPU raster targets use `resize_embedded`.
    pub fn resize_embedded_presentation(&mut self, physical: [u32; 2]) -> Result<(), RuntimeError> {
        self.validate_embedded_gpu_resize(physical)?;
        let refreshed = self
            .presenter
            .refresh_displays(self.presenter.scale(), physical);
        if let Ok(mut core) = self.ops.state.try_borrow_mut() {
            track_textures(&self.presenter, &mut core.ui);
        }
        refreshed?;
        self.profile.viewport = physical;
        Ok(())
    }
    /// Resize a GPU embedding whose OS scale produces a fractional logical
    /// viewport. The program prepares its device targets and scale first and
    /// restores them on failure. The core retains its one-unit viewport minimum
    /// for windows smaller than the OS scale. Package admission keeps its profile.
    pub fn resize_embedded_gpu(
        &mut self,
        logical: [f32; 2],
        physical: [u32; 2],
    ) -> Result<(), RuntimeError> {
        self.validate_embedded_gpu_resize(physical)?;
        if logical
            .iter()
            .any(|v| !v.is_finite() || *v <= 0.0 || *v > 32000.0)
        {
            return Err(RuntimeError::InvalidArgument);
        }
        let mut core = self.ops.core_mut()?;
        let refreshed = self
            .presenter
            .refresh_displays(self.presenter.scale(), physical);
        track_textures(&self.presenter, &mut core.ui);
        refreshed?;
        core.ui.set_viewport(logical[0], logical[1]);
        core.mutated();
        self.profile.viewport = physical;
        Ok(())
    }
    /// Resize a GPU embedding's auxiliary surface, keeping the primary
    /// display: a window manager that shows the surface in a tile of its own
    /// size. The program prepares the auxiliary display's descriptor for
    /// `physical` first and restores it on failure. The core's auxiliary root
    /// takes `logical`; the guest's layers under it follow when the guest
    /// calls `resizeAuxiliarySurface` (@pocketjs/framework/display).
    pub fn resize_auxiliary(&mut self, logical: [u32; 2], physical: [u32; 2]) -> Result<(), RuntimeError> {
        self.validate_embedded_gpu_resize(physical)?;
        if self.profile.auxiliary.is_none() || logical.contains(&0) || logical.iter().any(|v| *v > 32000) {
            return Err(RuntimeError::InvalidArgument);
        }
        let mut core = self.ops.core_mut()?;
        let refreshed = self.presenter.refresh_displays(self.presenter.scale(), self.profile.viewport);
        track_textures(&self.presenter, &mut core.ui);
        refreshed?;
        core.ui.create_auxiliary_surface(logical[0] as f32, logical[1] as f32);
        core.mutated();
        self.profile.auxiliary = Some(physical);
        self.profile.auxiliary_logical.to_mut()[0] = logical;
        Ok(())
    }
    fn validate_embedded_gpu_resize(&self, physical: [u32; 2]) -> Result<(), RuntimeError> {
        if self.state != State::Running || !self.embedded_viewport {
            return Err(RuntimeError::InvalidState);
        }
        if physical.contains(&0) || physical.iter().any(|v| *v > 65535) {
            return Err(RuntimeError::InvalidArgument);
        }
        if self
            .presenter
            .display_descriptors()
            .any(|d| d.target_ownership != pocket_drivers::TargetOwnership::DeviceOwned)
        {
            return Err(RuntimeError::InvalidArgument);
        }
        Ok(())
    }
    pub fn add_provider(&mut self, provider: Box<dyn OpProvider>) -> Result<(), RuntimeError> {
        self.configuring()?;
        self.ops.add_provider(provider)
    }
    pub fn add_renderer<R: Renderer + 'static>(
        &mut self,
        renderer: R,
    ) -> Result<RendererId, RuntimeError>
    where
        R::Submission: 'static,
    {
        self.configuring()?;
        Ok(self.presenter.add_renderer(renderer)?)
    }
    /// Register the software renderer that [`RendererId::SOFTWARE`] (slot 0,
    /// `POCKET_RENDERER_SOFTWARE`) names. `renderer` serves scale 1;
    /// `rescale` returns a renderer for another integer scale and must
    /// declare the same descriptor. The runtime calls it when boot selects the
    /// package's scale and when `resize_embedded`,
    /// `resize_embedded_presentation`, `resize_embedded_gpu` or
    /// `resize_auxiliary` refresh the displays. Call it once, before a display
    /// binds slot 0; until then `add_display` with slot 0 returns
    /// `InvalidRenderer`. `add_renderer` numbers other renderers from 1.
    pub fn set_software_renderer<R, F>(
        &mut self,
        renderer: R,
        rescale: F,
    ) -> Result<(), RuntimeError>
    where
        R: Renderer + 'static,
        R::Submission: 'static,
        F: FnMut(u32) -> Result<R, pocket_drivers::RenderError> + 'static,
    {
        self.configuring()?;
        Ok(self.presenter.set_software_renderer(renderer, rescale)?)
    }
    pub fn add_display<D: DisplayOutput + 'static>(
        &mut self,
        display: D,
        renderer: RendererId,
    ) -> Result<DisplayId, RuntimeError>
    where
        D::Token: 'static,
    {
        self.configuring()?;
        Ok(self.presenter.add_display(display, renderer)?)
    }
    fn validate_boot_drivers(&self) -> Result<(), RuntimeError> {
        self.configuring()?;
        if self.guest.is_none() {
            return Err(RuntimeError::MissingGuest);
        }
        let mut primary = false;
        let mut auxiliary = false;
        for descriptor in self.presenter.display_descriptors() {
            match descriptor.role {
                DisplayRole::Primary => {
                    primary = true;
                }
                DisplayRole::Auxiliary => {
                    auxiliary = true;
                    if self.profile.auxiliary.is_none() {
                        return Err(RuntimeError::ProfileMismatch);
                    }
                }
                _ => return Err(RuntimeError::ProfileMismatch),
            }
        }
        if !primary || self.profile.auxiliary.is_some() && !auxiliary {
            return Err(RuntimeError::MissingDisplay);
        }
        let classes = self
            .inputs
            .iter()
            .fold(InputClasses::NONE, |classes, source| {
                classes | source.classes()
            });
        if !classes.contains(self.profile.required_inputs) {
            return Err(RuntimeError::MissingInput);
        }
        Ok(())
    }
    fn presentation_layout(
        &self,
        viewport: [u32; 2],
        auxiliary: Option<[u32; 2]>,
    ) -> Result<(u32, Option<[u32; 2]>), RuntimeError> {
        if !self.profile.admits_viewport(viewport)
            || auxiliary.is_some_and(|size| !self.profile.auxiliary_logical.contains(&size))
        {
            return Err(RuntimeError::ProfileMismatch);
        }
        let candidates: Vec<Option<[u32; 2]>> = match auxiliary {
            Some(size) => alloc::vec![Some(size)],
            None if self.profile.auxiliary.is_some() => self
                .profile
                .auxiliary_logical
                .iter()
                .copied()
                .map(Some)
                .collect(),
            None => alloc::vec![None],
        };
        for auxiliary in candidates {
            let mut raster_scale = None;
            let mut primary_gpu_scale = None;
            let mut valid = true;
            for display in self.presenter.display_descriptors() {
                let (logical, panel, dynamic) = match display.role {
                    DisplayRole::Primary => (
                        viewport,
                        self.profile.viewport,
                        self.profile.dynamic_viewport.is_some(),
                    ),
                    DisplayRole::Auxiliary => (
                        auxiliary.ok_or(RuntimeError::ProfileMismatch)?,
                        self.profile
                            .auxiliary
                            .ok_or(RuntimeError::ProfileMismatch)?,
                        false,
                    ),
                    _ => return Err(RuntimeError::ProfileMismatch),
                };
                let physical = [display.width, display.height];
                if !self.embedded_viewport {
                    let expected = [
                        logical[0] * self.profile.density,
                        logical[1] * self.profile.density,
                    ];
                    if if dynamic {
                        physical != expected
                    } else {
                        physical != panel && physical != [panel[1], panel[0]]
                    } {
                        valid = false;
                        break;
                    }
                }
                let scale = physical[0] / logical[0];
                // The coordinator derives auxiliary resource geometry from the
                // shared integer scale. Primary GPU outputs own their mapping.
                if display.target_ownership == pocket_drivers::TargetOwnership::CpuVisible
                    || display.role == DisplayRole::Auxiliary
                {
                    if !(1..=4).contains(&scale)
                        || physical != [logical[0] * scale, logical[1] * scale]
                        || raster_scale.is_some_and(|previous| previous != scale)
                    {
                        valid = false;
                        break;
                    }
                    raster_scale = Some(scale);
                } else if (1..=4).contains(&scale)
                    && physical == [logical[0] * scale, logical[1] * scale]
                {
                    primary_gpu_scale = Some(scale);
                }
            }
            if valid {
                return Ok((raster_scale.or(primary_gpu_scale).unwrap_or(1), auxiliary));
            }
        }
        Err(RuntimeError::ProfileMismatch)
    }
    /// Start code and assets linked into an AOT program. No package source or
    /// JavaScript payload is read. The generated artifact's profile hash must
    /// match this instance, its viewport must be declared by that profile,
    /// and its baked `tick_hz` must be a whole multiple of a profile cadence.
    /// Presentation is deferred until `present` or `skip_presentation`.
    pub fn boot_aot_deferred(
        &mut self,
        profile_hash: [u8; 32],
        viewport: [u32; 2],
        physics: bool,
        tick_hz: u32,
    ) -> Result<(), RuntimeError> {
        self.validate_boot_drivers()?;
        let cadence_hz = pocket_package::admission::cadence_for(tick_hz, &self.profile.cadences);
        if profile_hash != self.config.profile_hash
            || !self.profile.admits_viewport(viewport)
            || self.source.is_some()
            || cadence_hz.is_none()
            || (physics && !self.ops.core()?.ui.has_physics())
        {
            return Err(RuntimeError::ProfileMismatch);
        }
        let timing = Timing {
            tick_hz,
            cadence_hz: cadence_hz.unwrap(),
        };
        let (scale, auxiliary_viewport) = self.presentation_layout(viewport, None)?;
        self.start_clock(timing)?;
        self.presenter.set_scale(scale)?;
        let auxiliary_root = {
            let mut state = self.ops.core_mut()?;
            state
                .ui
                .set_viewport(viewport[0] as f32, viewport[1] as f32);
            state.physics = physics;
            if let Some(aux) = auxiliary_viewport {
                state
                    .ui
                    .create_auxiliary_surface(aux[0] as f32, aux[1] as f32);
            }
            state.ui.auxiliary_surface_root()
        };
        let environment = GuestEnvironment {
            host: &self.profile.id,
            host_abi: self.config.host_abi,
            tick_hz: timing.tick_hz,
            sim_hz: timing.cadence_hz,
            viewport,
            auxiliary_viewport,
            auxiliary_root,
            raster_density: self.profile.density,
            heap_limit: self.config.heap_limit,
            pak: &[],
            worker_javascript: &[],
            assets: None,
        };
        let guest = self.guest.as_mut().unwrap();
        self.guest_initialized = true;
        if let Err(error) = guest.initialize(self.ops.clone(), &environment) {
            self.state = State::Failed;
            guest.shutdown();
            self.guest_initialized = false;
            return Err(error);
        }
        self.state = State::Running;
        self.pending_frame = true;
        Ok(())
    }
    pub fn boot(&mut self) -> Result<(), RuntimeError> {
        self.boot_deferred()?;
        self.present()
    }
    /// Admit and evaluate the package without presenting its initial tree.
    /// The program must call `present` before advancing the first guest frame.
    /// This allows a native scene to be established before its UI overlay.
    pub fn boot_deferred(&mut self) -> Result<(), RuntimeError> {
        self.validate_boot_drivers()?;
        // Without an installed physics engine the instance does not implement
        // ui.physics, whatever the profile declares: admission rejects a plan
        // that requests it.
        let composed: Vec<Cow<'static, str>>;
        let mut host = self
            .profile
            .host_facts(self.config.host_abi, self.config.profile_hash);
        if !self.ops.core()?.ui.has_physics() {
            composed = host
                .capabilities
                .iter()
                .filter(|name| *name != "ui.physics")
                .cloned()
                .collect();
            host.capabilities = &composed;
        }
        let source = self.source.as_mut().ok_or(RuntimeError::MissingPackage)?;
        let package = Rc::new(
            LoadedPackage::load(source.as_mut(), &host, self.config.heap_limit)
                .map_err(RuntimeError::Package)?,
        );
        // Admission read the same plan; these facts are present.
        let facts = pocket_package::plan_facts(package.plan())
            .map_err(|_| RuntimeError::ProfileMismatch)?;
        let viewport = [facts.viewport.width, facts.viewport.height];
        // A registered auxiliary display keeps its profile surface available
        // even when this package does not declare auxiliary content.
        let (scale, auxiliary_viewport) =
            self.presentation_layout(viewport, facts.auxiliary.map(|aux| [aux.width, aux.height]))?;
        self.presenter.set_scale(scale)?;
        let timing = package.timing;
        self.start_clock(timing)?;
        let (registry, auxiliary_root) = {
            let mut state = self.ops.core_mut()?;
            let registry = if self.native_assets {
                Some(assets::install(
                    &mut state.ui,
                    package.pak(),
                    Some(Rc::new(AdmittedPak(package.clone()))),
                )?)
            } else {
                None
            };
            state
                .ui
                .set_viewport(viewport[0] as f32, viewport[1] as f32);
            // Content that slides repeats its pixels only when it moves by
            // whole logical pixels; a display that moves retained pixels
            // then reuses them.
            state.ui.set_stable_motion_paint(
                self.presenter
                    .display_descriptors()
                    .any(|display| display.retained_move),
            );
            state.physics = facts.feature("ui.physics");
            if let Some(aux) = auxiliary_viewport {
                state
                    .ui
                    .create_auxiliary_surface(aux[0] as f32, aux[1] as f32);
            }
            *self.ops.package.borrow_mut() = Some(PackageAssets::Admitted(package.clone()));
            (registry, state.ui.auxiliary_surface_root())
        };
        self.package = Some(package.clone());
        let env = GuestEnvironment {
            host: &self.profile.id,
            host_abi: self.config.host_abi,
            tick_hz: timing.tick_hz,
            sim_hz: timing.cadence_hz,
            viewport,
            auxiliary_viewport,
            auxiliary_root,
            raster_density: self.profile.density,
            heap_limit: self.config.heap_limit,
            pak: package.pak(),
            worker_javascript: package.worker_javascript(),
            assets: registry.as_ref(),
        };
        let guest = self.guest.as_mut().unwrap();
        self.guest_initialized = true;
        let started = guest
            .initialize(self.ops.clone(), &env)
            .and_then(|()| evaluate_package(guest.as_mut(), &package));
        if let Err(error) = started {
            self.state = State::Failed;
            guest.shutdown();
            self.guest_initialized = false;
            return Err(error);
        }
        self.state = State::Running;
        self.pending_frame = true;
        Ok(())
    }
    /// Present the current tree. The previous frame of a Deferred renderer
    /// completes first, after this frame's draw. Immediate renderers finish
    /// all render and display work before this returns. A Deferred renderer's
    /// frame stays in flight through the next guest turn and completes at the
    /// next present, `complete_presentation`, a resize, or shutdown. Its
    /// zero-copy submission reads only texture storage; until it retires,
    /// freeing or overwriting those textures keeps the old storage unchanged.
    /// No other frame reference survives this call, and the core borrow ends
    /// when it returns, so guest dispatch in the next turn is not Busy.
    ///
    /// Both terminal outcomes permit another advance; a failed output can
    /// also be retried with `present` without running the guest again. A
    /// failed completion of the previous frame is reported here, before this
    /// frame is submitted. A guest that failed keeps its last tree
    /// presentable, for a host that draws its own transition over it;
    /// advancing that guest stays rejected.
    pub fn present(&mut self) -> Result<(), RuntimeError> {
        if !matches!(self.state, State::Running | State::Failed) {
            return Err(RuntimeError::InvalidState);
        }
        let mut state = self.ops.core_mut()?;
        self.pending_frame = false;
        state.ui.draw();
        state.ui.draw_auxiliary();
        if let Some(request) = &mut self.font_request {
            state.ui.take_font_requests().into_iter().for_each(request);
        }
        let presented = self.presenter.present(
            state.ui.current_draw_list(),
            state.ui.current_auxiliary_draw_list(),
            &state.ui,
        );
        track_textures(&self.presenter, &mut state.ui);
        presented?;
        Ok(())
    }
    /// Complete in-flight Deferred frames: renderer wait, display flush or
    /// wait, retirement. Call before reading a presented buffer, or before
    /// host work that needs the device idle. Returns Ok with nothing in
    /// flight. A failed completion returns its error once and invalidates
    /// the failed display's damage history.
    pub fn complete_presentation(&mut self) -> Result<(), RuntimeError> {
        let completed = self.presenter.complete();
        // A caller-held core guard defers the release to the next present.
        if let Ok(mut state) = self.ops.state.try_borrow_mut() {
            // SAFETY: every submission up to `retired_frame` has retired.
            unsafe { state.ui.release_textures(self.presenter.retired_frame()) };
        }
        Ok(completed?)
    }
    pub fn tick(&mut self) -> Result<(), RuntimeError> {
        self.advance()?;
        self.present()
    }
    /// Present a device-owned UI and submit host overlays before terminal
    /// rendering completion or a queued flush. The callback runs with the
    /// core borrowed; UI mutation through retained operation contexts is
    /// rejected during it. Deferred frames follow the `present` rules.
    pub fn present_with_overlay(
        &mut self,
        overlay: impl FnMut(DisplayId),
    ) -> Result<(), RuntimeError> {
        if self.state != State::Running {
            return Err(RuntimeError::InvalidState);
        }
        let mut state = self.ops.core_mut()?;
        self.pending_frame = false;
        state.ui.draw();
        state.ui.draw_auxiliary();
        if let Some(request) = &mut self.font_request {
            state.ui.take_font_requests().into_iter().for_each(request);
        }
        let presented = self.presenter.present_with_overlay(
            state.ui.current_draw_list(),
            state.ui.current_auxiliary_draw_list(),
            &state.ui,
            overlay,
        );
        track_textures(&self.presenter, &mut state.ui);
        presented?;
        Ok(())
    }
    /// Sample input, run one guest frame, and advance the core by the booted
    /// package's ticks per presented frame (`Timing::core_ticks`: tick rate
    /// divided by cadence). No rendering work is submitted; a Deferred frame
    /// from the last present may still be in flight. A subsequent advance is
    /// rejected until `present` runs, allowing the program to insert native
    /// scene commands between the two.
    pub fn advance(&mut self) -> Result<(), RuntimeError> {
        let ticks = self.timing.map_or(1, |timing| timing.core_ticks());
        self.advance_with_core_ticks(ticks)
    }
    /// Run one guest frame followed by a bounded number of fixed core steps.
    /// Embeddings that pick their own guest cadence pass the step count;
    /// `advance` passes the booted package's. No presentation occurs here.
    pub fn advance_with_core_ticks(&mut self, ticks: u32) -> Result<(), RuntimeError> {
        if !(1..=60).contains(&ticks) {
            return Err(RuntimeError::InvalidArgument);
        }
        if self.state != State::Running || self.pending_frame {
            return Err(RuntimeError::InvalidState);
        }
        self.input.clear();
        for source in &mut self.inputs {
            source.poll(&mut self.input);
        }
        let encoded = {
            let mut state = self.ops.core_mut()?;
            self.encoder.encode(&mut state.ui, &self.input.frame())?
        };
        let frame = GuestFrame {
            buttons: encoded.buttons,
            analog: encoded.analog,
            touches: &encoded.touches,
            hits: &encoded.hits,
            touch_surfaces: &encoded.surfaces,
            right_analog: encoded.right_analog,
            axis_deltas: &self.input.relative,
            motion: self.input.motion.as_ref(),
            text: &self.input.text,
            pointer: self.input.pointer,
            // Scroll belongs to the pointer's position and surface.
            scroll: match self.input.pointer {
                Some(_) => self.input.scroll,
                None => [0.0; 2],
            },
            touch_positions: &encoded.positions,
        };
        if let Err(error) = self
            .guest
            .as_mut()
            .ok_or(RuntimeError::MissingGuest)?
            .frame(&frame)
        {
            self.state = State::Failed;
            return Err(error);
        }
        {
            let mut state = self.ops.core_mut()?;
            for _ in 0..ticks {
                state.ui.tick();
            }
            state.mutated();
        }
        self.pending_frame = true;
        Ok(())
    }
    /// Discard a frame that has not submitted rendering work. Embeddings use
    /// this for headless fast-forward or deferring the first native surface.
    /// The next advance still runs exactly one guest turn.
    pub fn skip_presentation(&mut self) -> Result<(), RuntimeError> {
        if self.state != State::Running {
            return Err(RuntimeError::InvalidState);
        }
        self.pending_frame = false;
        Ok(())
    }
    pub fn collect(&mut self) -> Result<(), RuntimeError> {
        if self.state != State::Running {
            return Err(RuntimeError::InvalidState);
        }
        self.guest
            .as_mut()
            .ok_or(RuntimeError::MissingGuest)?
            .collect()
    }
    /// Complete in-flight Deferred frames, then shut the guest down. All
    /// device work is terminal before package and UI storage can be released.
    /// A failed completion is returned after the shutdown finishes.
    pub fn shutdown(&mut self) -> Result<(), RuntimeError> {
        let completed = self.complete_presentation();
        // Invalidation does not borrow the core: a caller may retain a read
        // guard while dropping Runtime. Package bytes remain in self.package
        // until guest shutdown, then all context-held package roots are gone.
        self.ops.active.set(false);
        self.ops.package.borrow_mut().take();
        if self.guest_initialized {
            if let Some(guest) = &mut self.guest {
                guest.shutdown();
            }
            self.guest_initialized = false;
        }
        self.package = None;
        self.state = State::Stopped;
        self.pending_frame = false;
        completed
    }
}

/// Drop texture storage kept for frames whose submissions retired, then pin
/// the textures an in-flight zero-copy submission reads.
fn track_textures(presenter: &Coordinator, ui: &mut Ui) {
    // SAFETY: every submission up to `retired_frame` has retired.
    unsafe { ui.release_textures(presenter.retired_frame()) };
    if let Some((frame, handles)) = presenter.borrowed_textures() {
        ui.retain_textures(frame, handles);
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        let _ = self.shutdown();
    }
}
