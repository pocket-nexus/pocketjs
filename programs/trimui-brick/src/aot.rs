//! A MicroTS-compiled app linked in place of a package: `pocket compile --aot
//! --out DIR` writes its Rust, styles and baked fonts to DIR, and the build
//! reads them from TRIMUI_BRICK_AOT_GENERATED. The app is the runtime's guest
//! (microts::runtime::AotGuest); no JavaScript engine runs.
// The generated load_images takes the Ui and ignores it when the app has no images.
#![allow(unused_variables)]
use microts::{
    runtime::{AotApp, AotGuest},
    spec::btn,
    HasButton, HasRelativeAxis, Host, Input, Ui,
};
use pocket_runtime::{GuestEnvironment, GuestFrame, Runtime, RuntimeError};

include!(concat!(env!("TRIMUI_BRICK_AOT_GENERATED"), "/include.rs"));

/// What the generated view asks of its host: the retained UI, the confirm
/// button and the primary axis (apps/solid-aot-lab's LabHost).
pub struct BrickHost(Ui);
impl Host for BrickHost {
    fn ui(&self) -> &Ui {
        &self.0
    }
    fn ui_mut(&mut self) -> &mut Ui {
        &mut self.0
    }
    fn into_ui(self) -> Ui {
        self.0
    }
}
impl HasButton<{ btn::CROSS }> for BrickHost {}
impl HasRelativeAxis<0> for BrickHost {}

pub type App = generated::AppApp<generated::AppModel, BrickHost>;

impl AotApp for Box<App> {
    fn mount(mut ui: Ui, environment: &GuestEnvironment<'_>) -> Result<Self, RuntimeError> {
        if environment.tick_hz != TICK_HZ {
            return Err(RuntimeError::ProfileMismatch);
        }
        if !ui.load_styles(include_bytes!(concat!(
            env!("TRIMUI_BRICK_AOT_GENERATED"),
            "/styles.bin"
        ))) {
            return Err(RuntimeError::Guest);
        }
        load_fonts(&mut ui);
        load_images(&mut ui);
        let mut app = Box::new(App::new(
            BrickHost(ui),
            generated::AppProps {},
            generated::AppModel::default(),
        ));
        let first = app.ui().initial_focus();
        app.ui_mut().set_focus(first);
        Ok(app)
    }
    fn frame(&mut self, frame: &GuestFrame<'_>) -> Result<(), RuntimeError> {
        App::frame(self, &Input::buttons(frame.buttons));
        Ok(())
    }
}

/// Make the compiled app the guest and boot it at the profile's first
/// logical viewport.
pub fn boot(runtime: &mut Runtime, viewport: [u32; 2]) -> Result<(), RuntimeError> {
    let (guest, _) = AotGuest::<Box<App>>::new();
    runtime.set_guest(Box::new(guest))?;
    runtime.boot_aot_deferred(crate::profile::PROFILE_HASH, viewport, false, TICK_HZ)?;
    runtime.skip_presentation()
}
