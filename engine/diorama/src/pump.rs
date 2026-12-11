//! The host side of a tape, for programs that hold the application's tape,
//! inbox and image-name list as Rust values: a MicroTS-compiled model
//! (`@pocketjs/framework/diorama` compiled with the app) exposes them as the
//! model fields `diorama_tape`, `diorama_inbox` and `diorama_images`. The
//! guest-side counterpart is `framework/src/diorama/host.ts`.
//!
//! Each frame the host calls [`Pump::receive`] before the model's frame (the
//! events of the previous ticks enter the inbox) and [`Pump::send`] after it
//! (the records the frame queued reach the engine before this frame's core
//! ticks).

use alloc::string::String;
use alloc::vec::Vec;

use pocketjs_core::spec::diorama as ds;
use pocketjs_core::spec::physics as ps;
use pocketjs_core::Ui;

/// The names already bound to texture handles.
#[derive(Default)]
pub struct Pump {
    bound: usize,
    buffer: Vec<f64>,
    events: Vec<f64>,
}

impl Pump {
    pub fn new() -> Pump {
        Pump::default()
    }

    /// Send `tape` (cleared) to the engine, preceded by `image` records for
    /// the names added to `images` since the last call. `resolve` maps an
    /// image name to its texture handle (-1 when unknown).
    pub fn send(&mut self, ui: &mut Ui, tape: &mut Vec<f64>, images: &[String], mut resolve: impl FnMut(&str) -> i32) {
        if tape.is_empty() && self.bound >= images.len() {
            return;
        }
        self.buffer.clear();
        self.buffer.extend_from_slice(&[0.0, ps::CMD_TAPE as f64, 0.0]);
        while self.bound < images.len() {
            let handle = resolve(&images[self.bound]);
            self.buffer.extend_from_slice(&[ds::OP_IMAGE as f64, 2.0, self.bound as f64, handle as f64]);
            self.bound += 1;
        }
        self.buffer.extend_from_slice(tape);
        tape.clear();
        ui.physics_apply(&self.buffer);
    }

    /// [`Pump::send`] with the names already resolved: `handles[i]` is the
    /// texture of `images[i]` (-1 when unknown), for a host whose name table
    /// and core cannot be borrowed together.
    pub fn send_resolved(&mut self, ui: &mut Ui, tape: &mut Vec<f64>, handles: &[i32]) {
        if tape.is_empty() && self.bound >= handles.len() {
            return;
        }
        self.buffer.clear();
        self.buffer.extend_from_slice(&[0.0, ps::CMD_TAPE as f64, 0.0]);
        while self.bound < handles.len() {
            self.buffer.extend_from_slice(&[ds::OP_IMAGE as f64, 2.0, self.bound as f64, handles[self.bound] as f64]);
            self.bound += 1;
        }
        self.buffer.extend_from_slice(tape);
        tape.clear();
        ui.physics_apply(&self.buffer);
    }

    /// Names bound so far: a host resolves `images[bound()..]` before
    /// [`Pump::send_resolved`].
    pub fn bound(&self) -> usize {
        self.bound
    }

    /// Append the pending event records to `inbox`.
    pub fn receive(&mut self, ui: &mut Ui, inbox: &mut Vec<f64>) {
        if !ui.physics_has_events() {
            return;
        }
        ui.physics_take_events(&mut self.events);
        inbox.extend_from_slice(&self.events);
    }
}

/// One tilt sample (g, sensor axes) into the engine.
pub fn tilt(ui: &mut Ui, x: f32, y: f32, z: f32) {
    ui.physics_input(ps::INPUT_TILT, &[x, y, z]);
}
