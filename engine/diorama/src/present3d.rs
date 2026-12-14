//! Per-tick presentation of the 2.5D objects: projected actors (projected.rs),
//! strikers (strike.rs) and the draw order of depth-sorted layers.

use alloc::vec::Vec;

use pocketjs_core::fmath::{sqrtf, PI};
use pocketjs_core::spec;
use pocketjs_core::spec::diorama as ds;
use pocketjs_core::spec::physics as ps;
use pocketjs_core::Ui;

use crate::strike::{self, Outcome, Scene};
use crate::{frames, projected, Actor, Diorama, Entry, Object};

/// Least opacity of a shown projected layer and of its shadow. A layer at
/// opacity 0 leaves the draw list, and a presenter that diffs draw lists
/// operation by operation repaints the whole screen when their count
/// changes; at 1/256 the layer keeps its operation and draws no visible
/// change, so a fading shadow repaints its own box only.
pub(crate) const OPACITY_FLOOR: f32 = 1.0 / 256.0;

/// The height a projected burst of an event starts at: the `nx` word of
/// `strike` and `graze` events and of application cues (1000 and up), the
/// ground for the others.
pub(crate) fn event_altitude(kind: u32, record: &[f64]) -> f64 {
    if kind == ds::EVENT_STRIKE || kind == ps::EVENT_GRAZE || kind >= 1000 {
        record[5]
    } else {
        0.0
    }
}

impl Diorama {
    /// Move a layer to draw order `z`, reinserting its node only when the
    /// order among the stage's layers changes.
    pub(crate) fn set_layer_z(&mut self, ui: &mut Ui, node: i32, z: f32) {
        let Some(i) = self.layers.iter().position(|l| l.node == node) else { return };
        if self.layers[i].z == z {
            return;
        }
        self.layers[i].z = z;
        let before = i == 0 || self.layers[i - 1].z <= z;
        let after = i + 1 >= self.layers.len() || z <= self.layers[i + 1].z;
        if before && after {
            return;
        }
        let layer = self.layers.remove(i);
        let at = self.layers.iter().position(|l| l.z > z).unwrap_or(self.layers.len());
        let anchor = self.layers.get(at).map_or(0, |l| l.node);
        ui.insert_before(self.stage, node, anchor);
        self.layers.insert(at, layer);
    }

    /// A projected actor: camera placement, size level, frame, shadow and
    /// draw order.
    pub(crate) fn present_projected(&mut self, ui: &mut Ui, a: &mut Actor, dt: f32) {
        let Some(p) = a.projection.take() else { return };
        a.clock += dt;
        let camera = self.camera(p.camera);
        let handle = self.handle(a.body);
        let state = if a.body != 0 { self.physics.body_state(handle) } else { None };
        let height = if a.body != 0 { self.physics.body_height(handle) } else { None };
        let (x, y) = state.map_or(a.pos, |s| (s.x, s.y));
        let lift = height.map_or(0.0, |h| h.0);
        let shown = a.visible && (a.body == 0 || state.is_some());
        let point = camera.as_ref().and_then(|c| c.project(x, y, lift + p.altitude));
        let ground = camera.as_ref().and_then(|c| c.project(x, y, 0.0));
        let (Some(point), Some(ground), true) = (point, ground, shown) else {
            // Hidden: opacity 0. Behind the camera: kept where it was at the
            // floor opacity, in the draw list.
            let rest = if shown { OPACITY_FLOOR } else { 0.0 };
            ui.set_physics_value(a.node, spec::prop::OPACITY, rest);
            if a.shadow_node != 0 {
                ui.set_physics_value(a.shadow_node, spec::prop::OPACITY, rest);
            }
            a.projection = Some(p);
            return;
        };
        let levels = p.levels();
        let (level, scale) = p.level(point.w);
        let per_level = (a.frame_handles.len() / levels).max(1);
        let local = if !a.clips.is_empty() {
            a.clips.step(dt) as usize
        } else if a.mode == ds::FRAMES_TIME {
            frames::time_frame(a.clock, a.fps, per_level as u32) as usize
        } else if a.mode == ds::FRAMES_ANGLE {
            // A ballistic body turns its frames with its topspin.
            let angle = match height {
                Some(h) => {
                    a.roll += h.2 / (PI / 180.0) * dt;
                    a.roll
                }
                None => state.map_or(0.0, |s| s.angle / (PI / 180.0)),
            };
            a.selector.as_mut().map_or(0, |s| s.step(angle)) as usize
        } else {
            0
        };
        let index = (level.min(levels - 1) * per_level + local.min(per_level - 1)).min(a.frame_handles.len() - 1);
        let tex = a.frame_handles[index];
        if tex != a.shown {
            ui.set_image(a.node, tex);
            a.shown = tex;
        }
        let (vw, vh) = ui.viewport();
        let pin = p.pin_on(a.w, a.h);
        let point = projected::keep_on_screen(point, pin, a.w, a.h, scale, vw, vh);
        let (tx, ty, ox, oy) = projected::place(point, pin, a.w, a.h);
        ui.set_physics_value(a.node, spec::prop::ORIGIN_X, ox);
        ui.set_physics_value(a.node, spec::prop::ORIGIN_Y, oy);
        ui.set_physics_value(a.node, spec::prop::SCALE_X, scale);
        ui.set_physics_value(a.node, spec::prop::SCALE_Y, scale);
        ui.set_physics_value(a.node, spec::prop::TRANSLATE_X, tx);
        ui.set_physics_value(a.node, spec::prop::TRANSLATE_Y, ty);
        ui.set_physics_value(a.node, spec::prop::OPACITY, a.opacity.max(OPACITY_FLOOR));
        if p.depth_sort {
            self.set_layer_z(ui, a.node, a.z - ground.w);
        }
        if a.shadow_node != 0 {
            let (sw, sh) = a.shadow_size;
            let (shadow_scale, fade) = p.shadow(ground.w, lift);
            let ground = projected::keep_on_screen(ground, (sw * 0.5, sh * 0.5), sw, sh, shadow_scale, vw, vh);
            let (sx, sy, _, _) = projected::place(ground, (sw * 0.5, sh * 0.5), sw, sh);
            ui.set_physics_value(a.shadow_node, spec::prop::SCALE_X, shadow_scale);
            ui.set_physics_value(a.shadow_node, spec::prop::SCALE_Y, shadow_scale);
            ui.set_physics_value(a.shadow_node, spec::prop::TRANSLATE_X, sx);
            ui.set_physics_value(a.shadow_node, spec::prop::TRANSLATE_Y, sy);
            ui.set_physics_value(a.shadow_node, spec::prop::OPACITY, (a.shadow_opacity * fade).max(OPACITY_FLOOR));
            if p.depth_sort {
                // Under its own layer, above the layers farther away.
                self.set_layer_z(ui, a.shadow_node, a.shadow_z.unwrap_or(a.z) - ground.w - 0.001);
            }
        }
        a.projection = Some(p);
    }

    /// Every striker's tick; returns the `strike` and `whiff` records (for
    /// the feedback rules) and queues them for the guest. Swing clips start
    /// on the strikers' actors.
    pub(crate) fn present_strikers(&mut self, dt: f32) -> Vec<f64> {
        let mut records = Vec::new();
        let mut plays: Vec<(u32, u32)> = Vec::new();
        for slot in 0..self.objects.len() {
            let Some(object) = self.objects[slot].take() else { continue };
            let Object::Striker(mut striker) = object else {
                self.objects[slot] = Some(object);
                continue;
            };
            let s = &mut striker;
            let (body, target) = (self.handle(s.body), self.handle(s.target));
            let scene = match (self.physics.body_state(body), self.physics.body_state(target)) {
                (Some(b), Some(t)) => {
                    let z = self.physics.body_height(target).map_or(0.0, |h| h.0);
                    let vz = self.physics.body_height(target).map_or(0.0, |h| h.1);
                    Some(Scene { body: (b.x, b.y), target: (t.x, t.y, z), velocity: (t.vx, t.vy, vz) })
                }
                _ => None,
            };
            let mut started = None;
            let outcome = strike::tick(s, scene, dt, &mut started);
            if let (Some(clip), true) = (started, s.actor != 0) {
                plays.push((s.actor, clip));
            }
            let record = match (outcome, scene) {
                (Outcome::Strike(timing), Some(sc)) => {
                    let (vx, vy, vz) = sc.velocity;
                    let speed = sqrtf(vx * vx + vy * vy + vz * vz);
                    self.physics.apply(&[target as f64, ps::CMD_PARK as f64, 0.0]);
                    Some([ds::EVENT_STRIKE as f64, s.id as f64, s.target as f64, sc.target.0 as f64, sc.target.1 as f64, sc.target.2 as f64, timing as f64, speed as f64])
                }
                (Outcome::Whiff, _) => Some([ds::EVENT_WHIFF as f64, s.id as f64, s.target as f64, 0.0, 0.0, 0.0, 0.0, 0.0]),
                _ => None,
            };
            if let Some(record) = record {
                records.extend_from_slice(&record);
                self.pending_events.push(record);
            }
            self.objects[slot] = Some(Object::Striker(striker));
        }
        for (actor, clip) in plays {
            if let Some(Entry::Object(slot)) = self.ids.get(&actor).copied() {
                if let Some(Some(Object::Actor(a))) = self.objects.get_mut(slot) {
                    a.clips.play(clip, true);
                }
            }
        }
        records
    }
}
