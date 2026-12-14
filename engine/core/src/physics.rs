//! The physics port of capability `ui.physics` (spec ops 52..56,
//! contracts/spec/physics.ts). The core owns the tick order and the
//! `physics_values` layer; the engine that fills that layer is a separate
//! crate a program installs with [`crate::Ui::set_physics`] before boot.
//!
//! Contract between the core and an implementation:
//!
//! - `Ui::tick` calls [`Physics::step`] once per core tick, after animation
//!   tracks and timelines advance, with layout of the primary and auxiliary
//!   surfaces current. It skips the call, and the relayout before it, while
//!   [`Physics::is_idle`] is true.
//! - An implementation writes only [`crate::tree::Node::physics_values`], and
//!   only on nodes it poses. `style::resolve` applies that layer after
//!   `anim_values`; `style::resolve_animated` stops before it, so `animate()`
//!   and `cancel_anim` never capture a physics pose.
//! - Releasing a view, by [`Physics::destroy`] or otherwise, clears that
//!   node's `physics_values` so the node returns to its styled pose.
//! - The same params, commands and tick count give the same bits on every
//!   host: the core's goldens and the guests' physics tests depend on it.
//! - After `step`, `Ui::tick` takes the engine out of the `Ui` and calls
//!   [`Physics::present`] with the `Ui`, while [`Physics::is_idle`] is false
//!   or [`Physics::has_scene`] is true. An engine that owns retained nodes or
//!   textures (a diorama: contracts/spec/diorama.ts) creates, poses and
//!   repaints them there through the `Ui`'s node and texture methods; during
//!   the call the `Ui` has no engine, so its physics wrappers are no-ops.
//! - [`Physics::input`] receives native input samples (contracts/spec/
//!   physics.ts `PHYSICS_INPUT`) from the host between ticks, and
//!   [`Physics::take_feedback`] hands the host the haptic and tone records the
//!   engine queued; neither crosses the guest.

use alloc::vec::Vec;

use crate::tree::Tree;

/// A 2D physics engine driven by the core tick and the physics ops.
pub trait Physics {
    /// True when no world is alive; `Ui::tick` then skips [`Physics::step`].
    fn is_idle(&self) -> bool;
    /// Advance every world by one core tick of `dt` seconds and write poses
    /// into the views' `physics_values`. `aux_root` is the auxiliary surface
    /// root, 0 without one.
    fn step(&mut self, dt: f32, tree: &mut Tree, aux_root: i32);
    /// `physicsCreate(kind, params)`: a handle, or 0 when nothing was created.
    fn create(&mut self, kind: u32, params: &[f64]) -> i32;
    /// `physicsApply(records)`.
    fn apply(&mut self, records: &[f64]);
    /// `physicsDestroy(handle)`; released views get their styled pose back.
    fn destroy(&mut self, handle: i32, tree: &mut Tree);
    /// `physicsEvents()`: replace `out` with the pending event records.
    fn take_events(&mut self, out: &mut Vec<f64>);
    /// Whether `take_events` would return records.
    fn has_events(&self) -> bool;
    /// `physicsQuery(query, handle, a, b, c, d)`.
    fn query(&self, query: u32, handle: i32, a: f64, b: f64, c: f64, d: f64) -> f64;
    /// One sample of the native input `channel` (`PHYSICS_INPUT`).
    fn input(&mut self, channel: u32, values: &[f32]) {
        let _ = (channel, values);
    }
    /// True while the engine has retained nodes or textures to present even
    /// with no world alive.
    fn has_scene(&self) -> bool {
        false
    }
    /// After [`Physics::step`], with the engine taken out of `ui`: create,
    /// pose and repaint the nodes and textures the engine owns.
    fn present(&mut self, ui: &mut crate::Ui) {
        let _ = ui;
    }
    /// Replace `out` with the host feedback records queued since the last
    /// call (`DIORAMA_FEEDBACK_WORDS` f32 each).
    fn take_feedback(&mut self, out: &mut Vec<f32>) {
        out.clear();
    }
}
