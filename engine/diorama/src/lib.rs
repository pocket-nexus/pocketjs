//! Dioramas: baked scenes and natively driven actors on top of the physics
//! engine (contracts/spec/diorama.ts, capability `ui.physics`).
//!
//! [`Diorama`] implements [`pocketjs_core::Physics`] by wrapping
//! [`pocket_physics::Physics`]: every physics op keeps its meaning, so a host
//! installs a `Diorama` where it installed a `Physics`. On top of that it
//! reads TAPES (a `physicsApply` buffer whose first record is
//! `[0, PHYSICS_CMD.tape, 0]`): objects named by client ids, physics kinds
//! and the diorama kinds below, created and commanded with plain numbers, so
//! a compiled model drives it as well as a guest.
//!
//! Per core tick, after the physics step, [`Diorama::present`] runs with the
//! `Ui`:
//!
//! - It keeps one STAGE node, an absolutely positioned view as the first
//!   child of the primary root, and the image nodes of every layer under it
//!   in `z` order. Nodes are posed through their physics layer
//!   (translate, rotate, scale, opacity), so motion never runs layout.
//! - PLATES compose queued kit pieces into one PSM_5650 texture on `commit`
//!   (`compose`).
//! - ACTORS follow a body, pick a frame (`frames`), shade an impostor
//!   (`impostor`), draw a shadow, and play the fall into a sink when the
//!   physics engine reports `sink` for their body; the fall ends with a
//!   `fallen` event and is undone when the body moves again.
//! - FEEDBACK rules turn the tick's physics events into host records
//!   (motor, tone), jolts of the event's actors and particle bursts
//!   (`feedback`). A jolt moves the actor's image only; shaking the whole
//!   stage is an explicit command (`CMD_SHAKE`) because every frame it lasts
//!   repaints the full stage.
//!
//! Event records of tape objects carry client ids in place of handles.

#![cfg_attr(not(test), no_std)]

extern crate alloc;

pub mod camera;
pub mod clips;
pub mod compose;
pub mod counter;
pub mod feedback;
pub mod frames;
pub mod impostor;
pub mod lamp;
mod present3d;
pub mod projected;
pub mod pump;
pub mod strike;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_pinball;
#[cfg(test)]
mod tests_projected;

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use pocket_physics::Physics;
use pocketjs_core::fmath::{cosf, exp_neg, sinf, PI};
use pocketjs_core::spec;
use pocketjs_core::spec::diorama as ds;
use pocketjs_core::spec::physics as ps;
use pocketjs_core::tree::Tree;
use pocketjs_core::Ui;

use compose::{Rgba, Target};
use feedback::Rule;
use frames::{AngleFrames, Level};
use impostor::{Cube, Quat, Shade, SphereLut};
use present3d::event_altitude;
use lamp::Lamp;

/// Largest argc of one tape record.
const MAX_RECORD: usize = 16384;
/// The least opacity of a shown layer. Opacity 0 drops a node from the draw
/// list, and a presenter that diffs draw lists operation by operation
/// (pocket-render's damage tracker) repaints the whole screen when the
/// operations' count changes; at 1/256 the operation stays and only its box
/// repaints when the layer lights, fades or moves.
const DRAWN: f32 = 1.0 / 256.0;
/// Stage shake decay time constant, s.
const SHAKE_DECAY: f32 = 0.12;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Entry {
    Physics(i32),
    Object(usize),
}

struct Layer {
    node: i32,
    z: f32,
}

/// `[key, value]` pairs with finite values (the physics convention).
fn pairs(params: &[f64]) -> impl Iterator<Item = (u32, f64)> + '_ {
    params.chunks_exact(2).filter_map(|c| ((0.0..4096.0).contains(&c[0]) && c[1].is_finite()).then_some((c[0] as u32, c[1])))
}

fn client(v: f64) -> u32 {
    if v >= 1.0 && v <= ds::MAX_ID as f64 {
        v as u32
    } else {
        0
    }
}

// ---- objects --------------------------------------------------------------------

struct Stamp {
    image: u32,
    x: f32,
    y: f32,
    mode: u32,
    alpha: f32,
}

struct Plate {
    z: f32,
    w: u32,
    h: u32,
    x: f32,
    y: f32,
    opacity: f32,
    visible: bool,
    fill: Option<[u8; 3]>,
    stamps: Vec<Stamp>,
    commit: bool,
    node: i32,
    tex: i32,
}

struct Fall {
    t: f32,
    from: (f32, f32),
    to: (f32, f32),
    radius: f32,
    body: u32,
    done: bool,
}

struct Ball {
    tex: i32,
    lut: SphereLut,
    cube: Cube,
    q: Quat,
    /// The orientation and parameters the texture shows.
    shaded: Option<(Quat, Shade)>,
    /// A mirror ball's shading buffer (it reads the plate while shading) and
    /// the position the texture shows.
    scratch: Vec<u8>,
    shaded_at: (f32, f32),
}

struct Actor {
    id: u32,
    z: f32,
    w: f32,
    h: f32,
    opacity: f32,
    visible: bool,
    body: u32,
    offset: (f32, f32),
    pos: (f32, f32),
    texture: Option<u32>,
    frames: Vec<u32>,
    mode: u32,
    period: f32,
    fps: f32,
    levels: Vec<Level>,
    follow: f32,
    reach: f32,
    ease: f32,
    rotate: bool,
    shadow: Option<u32>,
    shadow_offset: (f32, f32),
    shadow_opacity: f32,
    shadow_z: Option<f32>,
    impostor: u32,
    normal: Option<u32>,
    diffuse: Option<u32>,
    specular: Option<u32>,
    albedo: Option<u32>,
    radius: f32,
    sink_time: f32,
    sink_scale: f32,
    sink_dark: f32,
    rim: Option<u32>,
    rim_z: Option<f32>,
    /// Placed through a camera (projected.rs).
    projection: Option<projected::Projection>,
    clips: clips::Clips,
    // runtime
    ready: bool,
    node: i32,
    shadow_node: i32,
    shadow_size: (f32, f32),
    rim_node: i32,
    rim_size: (f32, f32),
    frame_handles: Vec<i32>,
    shown: i32,
    selector: Option<AngleFrames>,
    clock: f32,
    ball: Option<Ball>,
    fall: Option<Fall>,
    /// Accumulated topspin angle of a projected ballistic body, degrees.
    roll: f32,
    // FRAMES_RANGE, raised, lamp, mirror, frame command
    range: (f32, f32),
    raise_layer: u32,
    raise_z: Option<f32>,
    raise_scale: f32,
    raise_shadow: f32,
    raised: bool,
    /// A second node at raiseZ showing the same picture: the layer switches
    /// between the two nodes' opacities instead of moving in the draw order,
    /// which a presenter would repaint as a whole screen.
    raised_node: i32,
    lamp: Option<Lamp>,
    reflect: u32,
    reflectivity: f32,
    reflect_edge: f32,
    frame_index: usize,
    /// A feedback rule's jolt: the actor's image moves, its shadow stays.
    shake: Shake,
}

/// A row of digit layers (`DIORAMA_KIND.counter`, counter.rs).
struct Counter {
    z: f32,
    x: f32,
    y: f32,
    opacity: f32,
    visible: bool,
    digits: usize,
    step: f32,
    flip_time: f32,
    leading: bool,
    frames: Vec<u32>,
    value: u64,
    ready: bool,
    handles: Vec<i32>,
    size: (f32, f32),
    nodes: Vec<i32>,
    flips: Vec<counter::Flip>,
}

struct Particles {
    z: f32,
    count: usize,
    params: Vec<f64>,
    ready: bool,
    nodes: Vec<i32>,
    emitter: i32,
    /// Bursts: (x, y, count, angle, spread, speedScale, altitude).
    pending: Vec<[f64; 7]>,
    projection: Option<projected::Projection>,
}

struct Feedbacks {
    rules: Vec<Rule>,
    last: Vec<f32>,
    sound: bool,
    haptics: bool,
}

enum Object {
    Plate(Plate),
    Actor(Actor),
    Particles(Particles),
    Feedback(Feedbacks),
    Camera(camera::Camera),
    Striker(strike::Striker),
    Counter(Counter),
}

impl Object {
    fn nodes(&self) -> Vec<i32> {
        match self {
            Object::Plate(p) => vec![p.node],
            Object::Actor(a) => vec![a.node, a.shadow_node, a.rim_node, a.raised_node],
            Object::Particles(p) => p.nodes.clone(),
            Object::Counter(c) => c.nodes.clone(),
            _ => Vec::new(),
        }
    }

    fn textures(&self) -> Vec<i32> {
        match self {
            Object::Plate(p) => vec![p.tex],
            Object::Actor(a) => a.ball.as_ref().map_or(Vec::new(), |b| vec![b.tex]),
            _ => Vec::new(),
        }
    }
}

fn plate(params: &[f64]) -> Plate {
    let mut p = Plate { z: 0.0, w: 512, h: 512, x: 0.0, y: 0.0, opacity: 1.0, visible: true, fill: None, stamps: Vec::new(), commit: false, node: 0, tex: -1 };
    for (k, v) in pairs(params) {
        let x = v as f32;
        match k {
            ds::KEY_Z => p.z = x,
            ds::KEY_WIDTH => p.w = v as u32,
            ds::KEY_HEIGHT => p.h = v as u32,
            ds::KEY_OPACITY => p.opacity = x,
            ps::KEY_X => p.x = x,
            ps::KEY_Y => p.y = x,
            _ => {}
        }
    }
    p
}

fn actor(id: u32, params: &[f64]) -> Actor {
    let mut a = Actor {
        id,
        z: 0.0,
        w: 0.0,
        h: 0.0,
        opacity: 1.0,
        visible: true,
        body: 0,
        offset: (0.0, 0.0),
        pos: (0.0, 0.0),
        texture: None,
        frames: Vec::new(),
        mode: ds::FRAMES_FIXED,
        period: 360.0,
        fps: 12.0,
        levels: Vec::new(),
        follow: 20.0,
        reach: 26.0,
        ease: 50.0,
        rotate: false,
        shadow: None,
        shadow_offset: (0.0, 0.0),
        shadow_opacity: 1.0,
        shadow_z: None,
        impostor: 0,
        normal: None,
        diffuse: None,
        specular: None,
        albedo: None,
        radius: 0.0,
        sink_time: 0.45,
        sink_scale: 0.55,
        sink_dark: 0.25,
        rim: None,
        rim_z: None,
        ready: false,
        node: 0,
        shadow_node: 0,
        shadow_size: (0.0, 0.0),
        rim_node: 0,
        rim_size: (0.0, 0.0),
        frame_handles: Vec::new(),
        shown: -1,
        selector: None,
        clock: 0.0,
        ball: None,
        fall: None,
        roll: 0.0,
        projection: projected::Projection::parse(pairs(params)),
        clips: clips::Clips::parse(pairs(params)),
        range: (0.0, 90.0),
        raise_layer: 0,
        raise_z: None,
        raise_scale: 1.0,
        raise_shadow: 1.0,
        raised: false,
        raised_node: 0,
        lamp: None,
        reflect: 0,
        reflectivity: 0.35,
        reflect_edge: 0.9,
        frame_index: 0,
        shake: Shake::default(),
    };
    let mut lamp = Lamp::default();
    let mut is_lamp = false;
    let mut level_turns: Vec<f32> = Vec::new();
    let mut level_frames: Vec<u32> = Vec::new();
    let image = |v: f64| (v >= 0.0).then_some(v as u32);
    for (k, v) in pairs(params) {
        let x = v as f32;
        match k {
            ds::KEY_Z => a.z = x,
            ds::KEY_WIDTH => a.w = x,
            ds::KEY_HEIGHT => a.h = x,
            ds::KEY_OPACITY => a.opacity = x,
            ds::KEY_BODY => a.body = client(v),
            ds::KEY_OFFSET_X => a.offset.0 = x,
            ds::KEY_OFFSET_Y => a.offset.1 = x,
            ps::KEY_X => a.pos.0 = x,
            ps::KEY_Y => a.pos.1 = x,
            ps::KEY_TEXTURE => a.texture = image(v),
            ds::KEY_FRAME => a.frames.extend(image(v)),
            ds::KEY_FRAME_MODE => a.mode = v as u32,
            ds::KEY_FRAME_PERIOD => a.period = x,
            ds::KEY_FRAME_FPS => a.fps = x,
            ds::KEY_LEVEL_TURN => level_turns.push(x),
            ds::KEY_LEVEL_FRAMES => level_frames.push(v as u32),
            ds::KEY_FOLLOW => a.follow = x,
            ds::KEY_REACH => a.reach = x,
            ds::KEY_EASE => a.ease = x,
            ds::KEY_ROTATE => a.rotate = v != 0.0,
            ds::KEY_SHADOW => a.shadow = image(v),
            ds::KEY_SHADOW_X => a.shadow_offset.0 = x,
            ds::KEY_SHADOW_Y => a.shadow_offset.1 = x,
            ds::KEY_SHADOW_OPACITY => a.shadow_opacity = x,
            ds::KEY_SHADOW_Z => a.shadow_z = Some(x),
            ds::KEY_IMPOSTOR => a.impostor = v as u32,
            ds::KEY_NORMAL => a.normal = image(v),
            ds::KEY_DIFFUSE => a.diffuse = image(v),
            ds::KEY_SPECULAR => a.specular = image(v),
            ds::KEY_ALBEDO => a.albedo = image(v),
            ds::KEY_SPHERE_RADIUS => a.radius = x,
            ds::KEY_SINK_TIME => a.sink_time = x.max(0.0),
            ds::KEY_SINK_SCALE => a.sink_scale = x,
            ds::KEY_SINK_DARK => a.sink_dark = x,
            ds::KEY_RIM => a.rim = image(v),
            ds::KEY_RIM_Z => a.rim_z = Some(x),
            ds::KEY_RANGE_FROM => a.range.0 = x,
            ds::KEY_RANGE_TO => a.range.1 = x,
            ds::KEY_RAISE_LAYER => a.raise_layer = v as u32,
            ds::KEY_RAISE_Z => a.raise_z = Some(x),
            ds::KEY_RAISE_SCALE => a.raise_scale = x,
            ds::KEY_RAISE_SHADOW => a.raise_shadow = x,
            ds::KEY_LAMP => is_lamp = v != 0.0,
            ds::KEY_GLOW => lamp.glow = x.clamp(0.0, 1.0),
            ds::KEY_DECAY => lamp.decay = x.max(0.0),
            ds::KEY_BLINK => lamp.blink = x.max(0.0),
            ds::KEY_REFLECT => a.reflect = client(v),
            ds::KEY_REFLECTIVITY => a.reflectivity = x,
            ds::KEY_REFLECT_EDGE => a.reflect_edge = x,
            _ => {}
        }
    }
    if is_lamp {
        a.lamp = Some(lamp);
    }
    if !level_turns.is_empty() && level_turns.len() == level_frames.len() {
        a.levels = level_turns.iter().zip(level_frames.iter()).map(|(&turn, &frames)| Level { turn, frames }).collect();
    }
    a
}

fn feedbacks(params: &[f64]) -> Feedbacks {
    let mut rules: Vec<Rule> = Vec::new();
    for (k, v) in pairs(params) {
        let x = v as f32;
        if k == ds::KEY_RULE {
            rules.push(Rule::new(v as u32));
            continue;
        }
        let Some(r) = rules.last_mut() else { continue };
        match k {
            ds::KEY_RULE_OBJECT => r.object = client(v),
            ds::KEY_RULE_SPEED_MIN => r.speed_min = x,
            ds::KEY_RULE_SPEED_MAX => r.speed_max = x,
            ds::KEY_VIBRATE_MS => r.vibrate_ms.0 = x,
            ds::KEY_VIBRATE_MS_MAX => r.vibrate_ms.1 = x,
            ds::KEY_VIBRATE_STRENGTH => r.vibrate_strength.0 = x,
            ds::KEY_VIBRATE_STRENGTH_MAX => r.vibrate_strength.1 = x,
            ds::KEY_TONE => r.tone.0 = x,
            ds::KEY_TONE_MAX => r.tone.1 = x,
            ds::KEY_TONE_SECONDS => r.tone_seconds = x,
            ds::KEY_SHAKE => r.shake = x,
            ds::KEY_BURST => r.burst = client(v),
            ds::KEY_BURST_COUNT => r.burst_count = x,
            ds::KEY_COOLDOWN => r.cooldown = x,
            ds::KEY_FLASH => r.flash = client(v),
            ds::KEY_FLASH_LEVEL => r.flash_level = x,
            _ => {}
        }
    }
    let last = vec![f32::NEG_INFINITY; rules.len()];
    Feedbacks { rules, last, sound: true, haptics: true }
}

fn counter_object(params: &[f64]) -> Counter {
    let mut c = Counter {
        z: 0.0,
        x: 0.0,
        y: 0.0,
        opacity: 1.0,
        visible: true,
        digits: 6,
        step: 0.0,
        flip_time: 0.12,
        leading: false,
        frames: Vec::new(),
        value: 0,
        ready: false,
        handles: Vec::new(),
        size: (0.0, 0.0),
        nodes: Vec::new(),
        flips: Vec::new(),
    };
    for (k, v) in pairs(params) {
        let x = v as f32;
        match k {
            ds::KEY_Z => c.z = x,
            ps::KEY_X => c.x = x,
            ps::KEY_Y => c.y = x,
            ds::KEY_OPACITY => c.opacity = x,
            ds::KEY_DIGITS => c.digits = (v as usize).clamp(1, 16),
            ds::KEY_DIGIT_STEP => c.step = x,
            ds::KEY_FLIP_TIME => c.flip_time = x.max(0.0),
            ds::KEY_LEADING => c.leading = v != 0.0,
            ds::KEY_FRAME if v >= 0.0 => c.frames.push(v as u32),
            _ => {}
        }
    }
    c
}

fn camera(params: &[f64]) -> camera::Camera {
    let mut c = camera::Camera { matrix: [0.0; 16], width: 0.0, height: 0.0 };
    let mut n = 0;
    for (k, v) in pairs(params) {
        match k {
            ds::KEY_MATRIX if n < 16 => {
                c.matrix[n] = v as f32;
                n += 1;
            }
            ds::KEY_VIEWPORT_WIDTH => c.width = v as f32,
            ds::KEY_VIEWPORT_HEIGHT => c.height = v as f32,
            _ => {}
        }
    }
    c
}

// ---- the engine -------------------------------------------------------------------

/// A decaying jolt (time constant `SHAKE_DECAY`) of the stage or of one
/// actor.
#[derive(Default)]
struct Shake {
    amplitude: f32,
    t: f32,
}

impl Shake {
    /// Start a jolt unless a stronger one is still running.
    fn kick(&mut self, amplitude: f32) {
        if amplitude > self.amplitude * exp_neg(self.t / SHAKE_DECAY) {
            *self = Shake { amplitude, t: 0.0 };
        }
    }

    /// Advance by `dt` and return the offset in px; None when idle.
    fn step(&mut self, dt: f32) -> Option<(f32, f32)> {
        if self.amplitude <= 0.0 {
            return None;
        }
        self.t += dt;
        let a = self.amplitude * exp_neg(self.t / SHAKE_DECAY);
        let t = self.t;
        if a < 0.1 {
            self.amplitude = 0.0;
            return Some((0.0, 0.0));
        }
        Some((a * sinf(2.0 * PI * 23.0 * t), a * cosf(2.0 * PI * 17.0 * t)))
    }
}

/// The physics engine plus the diorama objects of one `Ui`.
pub struct Diorama {
    physics: Physics,
    scratch: Tree,
    ids: BTreeMap<u32, Entry>,
    handles: BTreeMap<i32, u32>,
    images: Vec<i32>,
    objects: Vec<Option<Object>>,
    stage: i32,
    layers: Vec<Layer>,
    doomed_nodes: Vec<i32>,
    doomed_textures: Vec<i32>,
    feedback: Vec<f32>,
    shake: Shake,
    /// Fallen events waiting for the event buffer (queued in present).
    pending_events: Vec<[f64; 8]>,
    /// Seconds of presented ticks: the clock of rule cooldowns.
    clock: f32,
    /// `cue` records waiting for the next present.
    cues: Vec<[f64; 8]>,
}

impl Default for Diorama {
    fn default() -> Self {
        Self::new()
    }
}

impl Diorama {
    pub fn new() -> Self {
        Diorama {
            physics: Physics::new(),
            scratch: Tree::new(),
            ids: BTreeMap::new(),
            handles: BTreeMap::new(),
            images: Vec::new(),
            objects: Vec::new(),
            stage: 0,
            layers: Vec::new(),
            doomed_nodes: Vec::new(),
            doomed_textures: Vec::new(),
            feedback: Vec::new(),
            shake: Shake::default(),
            pending_events: Vec::new(),
            clock: 0.0,
            cues: Vec::new(),
        }
    }

    /// The wrapped physics engine.
    pub fn physics(&self) -> &Physics {
        &self.physics
    }

    /// The physics handle of a tape object, 0 when `id` names none.
    pub fn handle(&self, id: u32) -> i32 {
        match self.ids.get(&id) {
            Some(Entry::Physics(h)) => *h,
            _ => 0,
        }
    }

    /// The node of a tape layer (an actor's main node, a plate's node), 0
    /// before it is presented.
    pub fn layer_node(&self, id: u32) -> i32 {
        match self.ids.get(&id) {
            Some(Entry::Object(slot)) => match self.objects.get(*slot).and_then(|o| o.as_ref()) {
                Some(Object::Actor(a)) => a.node,
                Some(Object::Plate(p)) => p.node,
                _ => 0,
            },
            _ => 0,
        }
    }

    /// A camera object's view-projection (contracts/spec/diorama.ts
    /// `camera`), for programs that place actors in 3D.
    pub fn camera(&self, id: u32) -> Option<camera::Camera> {
        match self.ids.get(&id) {
            Some(Entry::Object(slot)) => match self.objects.get(*slot).and_then(|o| o.as_ref()) {
                Some(Object::Camera(c)) => Some(*c),
                _ => None,
            },
            _ => None,
        }
    }

    /// The stage node, 0 before the first layer is presented.
    pub fn stage(&self) -> i32 {
        self.stage
    }

    fn image(&self, index: Option<u32>) -> Option<i32> {
        index.and_then(|i| self.images.get(i as usize).copied()).filter(|&h| h >= 0)
    }

    // -- tapes --------------------------------------------------------------------

    fn tape(&mut self, records: &[f64]) {
        let mut i = 0;
        while i + 2 <= records.len() {
            let op = records[i];
            let argc = records[i + 1];
            if !(argc >= 0.0 && argc <= MAX_RECORD as f64) {
                return;
            }
            let end = i + 2 + argc as usize;
            if end > records.len() {
                return;
            }
            let args = &records[i + 2..end];
            match op as u32 {
                ds::OP_CREATE if args.len() >= 2 => self.tape_create(client(args[0]), args[1] as u32, &args[2..]),
                ds::OP_COMMAND if args.len() >= 2 => self.tape_command(args[0], args[1], &args[2..]),
                ds::OP_DESTROY if !args.is_empty() => self.remove(client(args[0])),
                ds::OP_IMAGE if args.len() >= 2 => {
                    let index = args[0];
                    if (0.0..65536.0).contains(&index) {
                        let index = index as usize;
                        if self.images.len() <= index {
                            self.images.resize(index + 1, -1);
                        }
                        self.images[index] = if args[1].is_finite() { args[1] as i32 } else { -1 };
                    }
                }
                _ => {}
            }
            i = end;
        }
    }

    fn tape_create(&mut self, id: u32, kind: u32, params: &[f64]) {
        if id == 0 {
            return;
        }
        self.remove(id);
        match kind {
            ps::KIND_WORLD | ps::KIND_BODY | ps::KIND_COLLIDER | ps::KIND_ZONE | ps::KIND_EMITTER => {
                let translated = self.translate(params);
                let handle = self.physics.create(kind, &translated);
                if handle != 0 {
                    self.ids.insert(id, Entry::Physics(handle));
                    self.handles.insert(handle, id);
                }
            }
            ds::KIND_PLATE | ds::KIND_ACTOR | ds::KIND_PARTICLES | ds::KIND_FEEDBACK | ds::KIND_CAMERA | ds::KIND_STRIKER | ds::KIND_COUNTER => {
                let object = match kind {
                    ds::KIND_PLATE => Object::Plate(plate(params)),
                    ds::KIND_ACTOR => Object::Actor(actor(id, params)),
                    ds::KIND_PARTICLES => {
                        let mut count = 16usize;
                        let mut z = 0.0;
                        for (k, v) in pairs(params) {
                            match k {
                                ds::KEY_COUNT => count = (v as usize).min(ps::MAX_POOL),
                                ds::KEY_Z => z = v as f32,
                                _ => {}
                            }
                        }
                        Object::Particles(Particles {
                            z,
                            count,
                            params: params.to_vec(),
                            ready: false,
                            nodes: Vec::new(),
                            emitter: 0,
                            pending: Vec::new(),
                            projection: projected::Projection::parse(pairs(params)),
                        })
                    }
                    ds::KIND_FEEDBACK => Object::Feedback(feedbacks(params)),
                    ds::KIND_STRIKER => {
                        let mut s = strike::Striker::parse(pairs(params));
                        s.id = id;
                        Object::Striker(s)
                    }
                    ds::KIND_COUNTER => Object::Counter(counter_object(params)),
                    _ => Object::Camera(camera(params)),
                };
                let slot = match self.objects.iter().position(|o| o.is_none()) {
                    Some(slot) => {
                        self.objects[slot] = Some(object);
                        slot
                    }
                    None => {
                        self.objects.push(Some(object));
                        self.objects.len() - 1
                    }
                };
                self.ids.insert(id, Entry::Object(slot));
            }
            _ => {}
        }
    }

    /// Physics params with client ids and image indices replaced by handles.
    fn translate(&self, params: &[f64]) -> Vec<f64> {
        let mut out = Vec::with_capacity(params.len());
        for (k, v) in pairs(params) {
            let v = match k {
                ps::KEY_WORLD | ps::KEY_GHOST | ps::KEY_OWNER => self.handle(client(v)) as f64,
                ps::KEY_TEXTURE => match self.image(Some(v as u32)) {
                    Some(h) => h as f64,
                    None => continue,
                },
                ps::KEY_VIEW | ps::KEY_NODE => continue,
                _ => v,
            };
            out.push(k as f64);
            out.push(v);
        }
        out
    }

    fn tape_command(&mut self, id: f64, cmd: f64, args: &[f64]) {
        let id = if id == 0.0 { 0 } else { client(id) };
        let cmd = if (0.0..65536.0).contains(&cmd) { cmd as u32 } else { return };
        if id == 0 {
            match cmd {
                ds::CMD_SHAKE => self.kick_shake(args.first().copied().unwrap_or(0.0) as f32),
                ds::CMD_CUE => {
                    let arg = |i: usize| args.get(i).copied().filter(|v| v.is_finite()).unwrap_or(0.0);
                    // [event, 0, 0, x, y, altitude, 0, speed]: altitude where
                    // projected bursts read it (event_altitude).
                    self.cues.push([arg(0), 0.0, 0.0, arg(1), arg(2), arg(3), 0.0, arg(4)]);
                }
                ps::CMD_INPUT => {
                    let mut record = vec![0.0, cmd as f64, args.len() as f64];
                    record.extend_from_slice(args);
                    self.physics.apply(&record);
                }
                _ => {}
            }
            return;
        }
        match self.ids.get(&id).copied() {
            Some(Entry::Physics(handle)) => {
                let mut record = vec![handle as f64, cmd as f64, args.len() as f64];
                record.extend_from_slice(args);
                self.physics.apply(&record);
            }
            Some(Entry::Object(slot)) => {
                let arg = |i: usize| args.get(i).copied().unwrap_or(0.0);
                let mut shake = None;
                match self.objects.get_mut(slot).and_then(|o| o.as_mut()) {
                    Some(Object::Plate(p)) => match cmd {
                        ds::CMD_FILL => p.fill = Some([arg(0) as u8, arg(1) as u8, arg(2) as u8]),
                        ds::CMD_STAMP => p.stamps.push(Stamp {
                            image: arg(0) as u32,
                            x: arg(1) as f32,
                            y: arg(2) as f32,
                            mode: arg(3) as u32,
                            alpha: if args.len() > 4 { arg(4) as f32 } else { 1.0 },
                        }),
                        ds::CMD_COMMIT => p.commit = true,
                        ds::CMD_SHOW => p.visible = arg(0) != 0.0,
                        _ => {}
                    },
                    Some(Object::Actor(a)) => match cmd {
                        ds::CMD_SHOW => a.visible = arg(0) != 0.0,
                        ds::CMD_PLACE => a.pos = (arg(0) as f32, arg(1) as f32),
                        ds::CMD_RESTORE => a.fall = None,
                        ds::CMD_PLAY => a.clips.play(arg(0).max(0.0) as u32, arg(1) != 0.0),
                        ds::CMD_FRAME => a.frame_index = arg(0).max(0.0) as usize,
                        ds::CMD_LIGHT => {
                            if let Some(l) = a.lamp.as_mut() {
                                l.light(arg(0) as f32, arg(1) as f32);
                            }
                        }
                        ds::CMD_FLASH => {
                            if let Some(l) = a.lamp.as_mut() {
                                l.flash(if args.is_empty() { 1.0 } else { arg(0) as f32 });
                            }
                        }
                        _ => {}
                    },
                    Some(Object::Counter(c)) => match cmd {
                        ds::CMD_VALUE => c.value = arg(0).max(0.0) as u64,
                        ds::CMD_SHOW => c.visible = arg(0) != 0.0,
                        _ => {}
                    },
                    Some(Object::Particles(p)) => {
                        if cmd == ds::CMD_EMIT {
                            p.pending.push([arg(0), arg(1), arg(2), arg(3), arg(4), if args.len() > 5 { arg(5) } else { 1.0 }, arg(6)]);
                        }
                    }
                    Some(Object::Striker(s)) => match cmd {
                        ds::CMD_SWING => s.pending = Some(arg(0).max(0.0) as u32),
                        ds::CMD_ARM => {
                            s.armed = arg(0) != 0.0;
                            if !s.armed {
                                s.swing = None;
                            }
                        }
                        _ => {}
                    },
                    Some(Object::Feedback(f)) => match cmd {
                        ds::CMD_ENABLE => {
                            f.sound = arg(0) != 0.0;
                            f.haptics = arg(1) != 0.0;
                        }
                        ds::CMD_SHAKE => shake = Some(arg(0) as f32),
                        _ => {}
                    },
                    _ => {}
                }
                if let Some(amplitude) = shake {
                    self.kick_shake(amplitude);
                }
            }
            None => {}
        }
    }

    fn remove(&mut self, id: u32) {
        match self.ids.remove(&id) {
            Some(Entry::Physics(handle)) => {
                self.handles.remove(&handle);
                self.physics.destroy(handle, &mut self.scratch);
            }
            Some(Entry::Object(slot)) => {
                if let Some(object) = self.objects.get_mut(slot).and_then(|o| o.take()) {
                    self.doomed_nodes.extend(object.nodes().into_iter().filter(|&n| n != 0));
                    self.doomed_textures.extend(object.textures().into_iter().filter(|&t| t >= 0));
                    if let Object::Particles(p) = &object {
                        if p.emitter != 0 {
                            self.physics.destroy(p.emitter, &mut self.scratch);
                        }
                    }
                }
            }
            None => {}
        }
    }

    fn kick_shake(&mut self, amplitude: f32) {
        self.shake.kick(amplitude);
    }

    /// The client id of a physics handle, or the handle itself.
    fn id_of(&self, handle: f64) -> f64 {
        if handle.is_finite() && handle >= i32::MIN as f64 && handle <= i32::MAX as f64 {
            if let Some(&id) = self.handles.get(&(handle as i32)) {
                return id as f64;
            }
        }
        handle
    }

    // -- presenting --------------------------------------------------------------

    fn ensure_stage(&mut self, ui: &mut Ui) -> i32 {
        if self.stage != 0 && ui.node_parent(self.stage) == spec::ROOT_ID {
            return self.stage;
        }
        if self.stage != 0 {
            // The guest removed the stage: every layer goes with it.
            ui.destroy_node(self.stage);
            self.layers.clear();
            for object in self.objects.iter_mut().flatten() {
                match object {
                    Object::Plate(p) => {
                        p.node = 0;
                        p.commit = p.commit || p.tex >= 0;
                    }
                    Object::Actor(a) => {
                        a.ready = false;
                        a.node = 0;
                        a.shadow_node = 0;
                        a.rim_node = 0;
                        a.raised_node = 0;
                    }
                    Object::Particles(p) => {
                        p.ready = false;
                        p.nodes.clear();
                    }
                    Object::Counter(c) => {
                        c.ready = false;
                        c.nodes.clear();
                    }
                    _ => {}
                }
            }
        }
        let (w, h) = ui.viewport();
        let stage = ui.create_node(spec::NodeType::View as u8);
        absolute(ui, stage, 0.0, 0.0, w, h);
        ui.insert_before(spec::ROOT_ID, stage, ui.first_child(spec::ROOT_ID));
        self.stage = stage;
        stage
    }

    /// Insert `node` into the stage after every layer with z at or below `z`.
    fn add_layer(&mut self, ui: &mut Ui, node: i32, z: f32) {
        let stage = self.ensure_stage(ui);
        let at = self.layers.iter().position(|l| l.z > z).unwrap_or(self.layers.len());
        let anchor = self.layers.get(at).map_or(0, |l| l.node);
        ui.insert_before(stage, node, anchor);
        self.layers.insert(at, Layer { node, z });
    }

    fn present_counter(&mut self, ui: &mut Ui, c: &mut Counter, dt: f32) {
        if !c.ready {
            let mut handles = Vec::new();
            for &index in &c.frames {
                let Some(h) = self.image(Some(index)) else { return };
                handles.push(h);
            }
            if handles.len() < 10 {
                return;
            }
            let Some(size) = texture_size(ui, handles[0]) else { return };
            c.size = size;
            if c.step <= 0.0 {
                c.step = size.0;
            }
            c.handles = handles;
            for _ in 0..c.digits {
                let node = ui.create_node(spec::NodeType::Image as u8);
                absolute(ui, node, 0.0, 0.0, size.0, size.1);
                ui.set_image(node, c.handles[0]);
                self.add_layer(ui, node, c.z);
                c.nodes.push(node);
            }
            c.flips = alloc::vec![counter::Flip { shown: counter::BLANK, t: 0.0 }; c.digits];
            c.ready = true;
        }
        let want = counter::digits_of(c.value, c.digits, c.leading);
        let blank = c.handles.get(10).copied();
        for i in 0..c.digits {
            let digit = c.flips[i].step(want[i], c.flip_time, dt);
            let node = c.nodes[i];
            let (handle, shown) = match digit {
                d if (0..10).contains(&d) => (c.handles[d as usize], true),
                _ => (blank.unwrap_or(c.handles[0]), blank.is_some()),
            };
            ui.set_image(node, handle);
            let x = c.x + (i as f32 - (c.digits as f32 - 1.0) * 0.5) * c.step - c.size.0 * 0.5;
            ui.set_physics_value(node, spec::prop::TRANSLATE_X, x);
            ui.set_physics_value(node, spec::prop::TRANSLATE_Y, c.y - c.size.1 * 0.5);
            // A blank digit stays drawn (DRAWN): a number gaining a digit
            // changes that digit's box, not the draw list.
            let alpha = if !c.visible { 0.0 } else if shown { c.opacity } else { DRAWN };
            ui.set_physics_value(node, spec::prop::OPACITY, alpha);
        }
    }

    fn react(&mut self, events: &[f64]) -> Vec<(u32, [f64; 7])> {
        let mut bursts = Vec::new();
        let mut host: Vec<[f32; 4]> = Vec::new();
        // (amplitude, the event's two objects): a rule shakes the actors of
        // the event's bodies, never the stage.
        let mut shakes: Vec<(f32, [f64; 2])> = Vec::new();
        let mut falls: Vec<(i32, (f32, f32), (f32, f32), i32)> = Vec::new();
        let mut flashes: Vec<(u32, f32)> = Vec::new();
        for r in events.chunks_exact(ps::EVENT_WORDS) {
            let kind = r[0] as u32;
            let first = self.id_of(r[1]);
            let second = self.id_of(r[2]);
            let speed = r[7] as f32;
            if kind == ps::EVENT_SINK {
                falls.push((r[2] as i32, (r[3] as f32, r[4] as f32), (r[5] as f32, r[6] as f32), r[1] as i32));
            }
            let time = self.clock;
            for object in self.objects.iter_mut().flatten() {
                let Object::Feedback(f) = object else { continue };
                for (i, rule) in f.rules.iter().enumerate() {
                    if rule.event != kind || (rule.object != 0 && rule.object as f64 != first) || time - f.last[i] < rule.cooldown {
                        continue;
                    }
                    let Some(out) = feedback::evaluate(rule, speed) else { continue };
                    f.last[i] = time;
                    if let (Some((ms, strength)), true) = (out.vibrate, f.haptics) {
                        host.push([ds::FEEDBACK_VIBRATE as f32, ms, strength, 0.0]);
                    }
                    if let (Some((midi, seconds)), true) = (out.tone, f.sound) {
                        host.push([ds::FEEDBACK_TONE as f32, midi, seconds, 0.0]);
                    }
                    if out.shake > 0.0 {
                        shakes.push((out.shake, [first, second]));
                    }
                    if let Some((particles, count)) = out.burst {
                        bursts.push((particles, [r[3], r[4], count as f64, -90.0, 360.0, 1.0, event_altitude(kind, r)]));
                    }
                    if let Some(flash) = out.flash {
                        flashes.push(flash);
                    }
                }
            }
        }
        for record in host {
            if self.feedback.len() < ds::FEEDBACK_MAX * ds::FEEDBACK_WORDS {
                self.feedback.extend_from_slice(&record);
            }
        }
        for (amplitude, bodies) in shakes {
            for object in self.objects.iter_mut().flatten() {
                if let Object::Actor(a) = object {
                    if a.body != 0 && bodies.contains(&(a.body as f64)) {
                        a.shake.kick(amplitude);
                    }
                }
            }
        }
        for (lamp, level) in flashes {
            if let Some(Entry::Object(slot)) = self.ids.get(&lamp).copied() {
                if let Some(Some(Object::Actor(a))) = self.objects.get_mut(slot) {
                    if let Some(l) = a.lamp.as_mut() {
                        l.flash(level);
                    }
                }
            }
        }
        for (body, from, to, zone) in falls {
            let Some(&body_id) = self.handles.get(&body) else { continue };
            let radius = self.physics.zone_circle(zone).map_or(0.0, |c| c.2);
            for object in self.objects.iter_mut().flatten() {
                if let Object::Actor(a) = object {
                    if a.body == body_id {
                        a.fall = Some(Fall { t: 0.0, from, to, radius, body: body_id, done: false });
                    }
                }
            }
        }
        bursts
    }

    fn present_plate(&mut self, ui: &mut Ui, p: &mut Plate) {
        if p.commit {
            if p.tex < 0 {
                p.tex = ui.create_texture(p.w, p.h, spec::psm::PSM_5650);
                if p.tex < 0 {
                    p.commit = false;
                    return;
                }
            }
            // Decode each distinct piece once.
            let mut pieces: BTreeMap<u32, Rgba> = BTreeMap::new();
            for s in &p.stamps {
                if pieces.contains_key(&s.image) {
                    continue;
                }
                let Some(handle) = self.image(Some(s.image)) else { return };
                let Some(piece) = decode(ui, handle) else { return };
                pieces.insert(s.image, piece);
            }
            let (fill, stamps) = (p.fill, &p.stamps);
            ui.with_texture_pixels(p.tex, |bytes, w, h, _| {
                let mut target = Target { bytes, w, h };
                if let Some([r, g, b]) = fill {
                    target.fill(r, g, b);
                }
                for s in stamps.iter().filter(|s| s.mode == ds::STAMP_BASE) {
                    target.over(&pieces[&s.image], s.x as i32, s.y as i32, s.alpha);
                }
                if stamps.iter().any(|s| s.mode == ds::STAMP_SHADOW) {
                    let mut mask = compose::shadow_mask(w, h);
                    for s in stamps.iter().filter(|s| s.mode == ds::STAMP_SHADOW) {
                        compose::add_shadow(&mut mask, w, h, &pieces[&s.image], s.x as i32, s.y as i32, s.alpha);
                    }
                    target.shade(&mask);
                }
                for s in stamps.iter().filter(|s| s.mode == ds::STAMP_OVER) {
                    target.over(&pieces[&s.image], s.x as i32, s.y as i32, s.alpha);
                }
            });
            p.stamps.clear();
            p.commit = false;
            if p.node == 0 {
                let node = ui.create_node(spec::NodeType::Image as u8);
                absolute(ui, node, p.x, p.y, p.w as f32, p.h as f32);
                ui.set_image(node, p.tex);
                self.add_layer(ui, node, p.z);
                p.node = node;
            }
        }
        if p.node != 0 {
            ui.set_physics_value(p.node, spec::prop::OPACITY, if p.visible { p.opacity } else { 0.0 });
        }
    }

    fn materialize_actor(&mut self, ui: &mut Ui, a: &mut Actor) -> bool {
        let mut size = (a.w, a.h);
        if a.impostor > 0 {
            let side = a.impostor;
            let images = [a.normal, a.diffuse, a.specular, a.albedo].map(|i| self.image(i));
            let [Some(n), Some(d), Some(s), Some(c)] = images else { return false };
            let (Some(n), Some(d), Some(s), Some(c)) = (decode(ui, n), decode(ui, d), decode(ui, s), decode(ui, c)) else { return false };
            let (Some(lut), Some(cube)) = (SphereLut::new(&n, &d, &s), Cube::from_grid(&c)) else { return false };
            if lut.side != side {
                return false;
            }
            let tex = ui.create_texture(side, side, spec::psm::PSM_8888);
            if tex < 0 {
                return false;
            }
            a.ball = Some(Ball { tex, lut, cube, q: Quat::IDENTITY, shaded: None, scratch: Vec::new(), shaded_at: (f32::NAN, f32::NAN) });
            a.frame_handles = vec![tex];
            if size.0 <= 0.0 {
                size = (side as f32, side as f32);
            }
        } else {
            let mut handles = Vec::new();
            let list: Vec<u32> = if a.frames.is_empty() { a.texture.into_iter().collect() } else { a.frames.clone() };
            for index in list {
                let Some(h) = self.image(Some(index)) else { return false };
                handles.push(h);
            }
            if handles.is_empty() {
                return false;
            }
            if size.0 <= 0.0 || size.1 <= 0.0 {
                let Some((w, h)) = texture_size(ui, handles[0]) else { return false };
                size = (if size.0 > 0.0 { size.0 } else { w }, if size.1 > 0.0 { size.1 } else { h });
            }
            a.frame_handles = handles;
        }
        a.w = size.0;
        a.h = size.1;
        if let Some(shadow) = self.image(a.shadow) {
            let Some((w, h)) = texture_size(ui, shadow) else { return false };
            let node = ui.create_node(spec::NodeType::Image as u8);
            absolute(ui, node, 0.0, 0.0, w, h);
            ui.set_image(node, shadow);
            self.add_layer(ui, node, a.shadow_z.unwrap_or(a.z - 1.0));
            a.shadow_node = node;
            a.shadow_size = (w, h);
        }
        let node = ui.create_node(spec::NodeType::Image as u8);
        absolute(ui, node, 0.0, 0.0, a.w, a.h);
        ui.set_image(node, a.frame_handles[0]);
        a.shown = a.frame_handles[0];
        self.add_layer(ui, node, a.z);
        a.node = node;
        if a.raise_layer != 0 {
            let raised = ui.create_node(spec::NodeType::Image as u8);
            absolute(ui, raised, 0.0, 0.0, a.w, a.h);
            ui.set_image(raised, a.frame_handles[0]);
            ui.set_physics_value(raised, spec::prop::OPACITY, DRAWN);
            self.add_layer(ui, raised, a.raise_z.unwrap_or(a.z));
            a.raised_node = raised;
        }
        if let Some(rim) = self.image(a.rim) {
            if let Some((w, h)) = texture_size(ui, rim) {
                let node = ui.create_node(spec::NodeType::Image as u8);
                absolute(ui, node, 0.0, 0.0, w, h);
                ui.set_image(node, rim);
                // Drawn at DRAWN between falls (present_actor), where the
                // last fall left it: a fall changes its box and opacity, not
                // the draw list.
                ui.set_physics_value(node, spec::prop::OPACITY, DRAWN);
                self.add_layer(ui, node, a.rim_z.unwrap_or(a.z + 1.0));
                a.rim_node = node;
                a.rim_size = (w, h);
            }
        }
        if a.mode == ds::FRAMES_ANGLE {
            // A projected actor's angle frames are those of one size level.
            let count = a.frame_handles.len() / a.projection.as_ref().map_or(1, |p| p.levels());
            a.selector = Some(AngleFrames::new(a.levels.clone(), count as u32, a.period, a.follow, a.reach, a.ease));
        }
        true
    }

    fn present_actor(&mut self, ui: &mut Ui, a: &mut Actor, dt: f32) {
        if !a.ready {
            if !self.materialize_actor(ui, a) {
                return;
            }
            a.ready = true;
        }
        if a.projection.is_some() {
            self.present_projected(ui, a, dt);
            return;
        }
        a.clock += dt;
        let handle = self.handle(a.body);
        let state = if a.body != 0 { self.physics.body_state(handle) } else { None };
        let origin = state.and_then(|s| self.physics.surface_origin(s.world, ps::SURFACE_PRIMARY)).unwrap_or((0.0, 0.0));
        let mut position = match state {
            Some(s) => (s.x - origin.0 + a.offset.0, s.y - origin.1 + a.offset.1),
            None => (a.pos.0 + a.offset.0, a.pos.1 + a.offset.1),
        };
        let mut visible = a.visible && (a.body == 0 || state.is_some());
        // A body on a raised layer (a ramp) draws the actor at raiseZ, larger.
        let raised = a.raise_layer != 0 && state.is_some_and(|s| s.layer & a.raise_layer != 0);
        a.raised = raised && a.raised_node != 0;
        let lift = if a.raised { (a.raise_scale, a.raise_shadow) } else { (1.0, 1.0) };
        // A fall: undone as soon as the body moves again (a teleport wakes it).
        if let (Some(fall), Some(s)) = (a.fall.as_ref(), state) {
            if !s.asleep && fall.t > 0.0 {
                a.fall = None;
            }
        }
        let mut scale = lift.0;
        let mut brightness = 1.0;
        let mut shadow_keep = 1.0;
        let mut clip = None;
        let mut rim_opacity: f32 = 0.0;
        let mut fallen = None;
        if let Some(fall) = a.fall.as_mut() {
            fall.t += dt;
            let u = if a.sink_time > 0.0 { (fall.t / a.sink_time).min(1.0) } else { 1.0 };
            let eased = 1.0 - (1.0 - u) * (1.0 - u);
            position = (fall.from.0 + (fall.to.0 - fall.from.0) * eased - origin.0, fall.from.1 + (fall.to.1 - fall.from.1) * eased - origin.1);
            scale = 1.0 + (a.sink_scale - 1.0) * u;
            brightness = 1.0 + (a.sink_dark - 1.0) * u;
            shadow_keep = 1.0 - u;
            rim_opacity = 1.0;
            if fall.radius > 0.0 {
                // The hole's opening in the actor's canvas.
                let cx = fall.to.0 - origin.0 - position.0 + a.w * 0.5;
                let cy = fall.to.1 - origin.1 - position.1 + a.h * 0.5;
                clip = Some((cx, cy, fall.radius, (1.0 - u * 2.5).max(0.0)));
            }
            if u >= 1.0 && !fall.done {
                fall.done = true;
                fallen = Some([ds::EVENT_FALLEN as f64, a.id as f64, fall.body as f64, fall.to.0 as f64, fall.to.1 as f64, 0.0, 0.0, 0.0]);
            }
            if a.rim_node != 0 {
                let (w, h) = a.rim_size;
                ui.set_physics_value(a.rim_node, spec::prop::TRANSLATE_X, fall.to.0 - origin.0 - w * 0.5);
                ui.set_physics_value(a.rim_node, spec::prop::TRANSLATE_Y, fall.to.1 - origin.1 - h * 0.5);
            }
        }
        if let Some(event) = fallen {
            self.pending_events.push(event);
        }
        if a.rim_node != 0 {
            // Between falls the rim stays drawn at DRAWN over the last hole
            // (its own picture there): showing it for a fall changes its box,
            // not the draw list, which a presenter would repaint whole.
            let rim = if a.visible { rim_opacity.max(DRAWN) } else { 0.0 };
            ui.set_physics_value(a.rim_node, spec::prop::OPACITY, rim);
        }
        // Frames and impostor shading.
        let angle = state.map_or(0.0, |s| s.angle / (PI / 180.0));
        if let Some(ball) = a.ball.as_mut() {
            if let Some(s) = state.filter(|s| !s.asleep) {
                let omega = impostor::rolling_omega(s.vx, s.vy, s.spin, a.radius);
                ball.q = ball.q.integrate(omega, dt);
            }
            let shade = Shade {
                scale,
                brightness,
                clip: clip.map(|(x, y, r, _)| (x, y, r)),
                clip_keep: clip.map_or(1.0, |c| c.3),
            };
            // A ball at rest (or turning by less than a quarter pixel) keeps
            // its texture: no shading, no texture revision, no damage. A
            // mirror ball also reshades when it moves: the floor it mirrors
            // changes with its position.
            let radius = if a.radius > 0.0 { a.radius } else { ball.lut.side as f32 * 0.5 };
            let moved = a.reflect != 0 && ((position.0 - ball.shaded_at.0).abs() > 0.25 || (position.1 - ball.shaded_at.1).abs() > 0.25);
            if moved || impostor::needs_shade(ball.shaded, ball.q, shade, radius * scale) {
                // A mirror ball reads the plate it rolls on.
                let floor = match self.ids.get(&a.reflect) {
                    Some(Entry::Object(slot)) if a.reflect != 0 => match self.objects.get(*slot).and_then(|o| o.as_ref()) {
                        Some(Object::Plate(p)) if p.tex >= 0 => Some((p.tex, p.x, p.y)),
                        _ => None,
                    },
                    _ => None,
                };
                let side = ball.lut.side as f32;
                let view = floor.and_then(|(tex, px, py)| ui.texture(tex).map(|v| (v, px, py)));
                match view {
                    Some((v, px, py)) if v.psm == spec::psm::PSM_5650 => {
                        let floor = impostor::Floor {
                            pixels: v.pixels,
                            w: v.w,
                            h: v.h,
                            x: position.0 - side * 0.5 - px,
                            y: position.1 - side * 0.5 - py,
                            radius: a.radius,
                            reflectivity: a.reflectivity,
                            edge: a.reflect_edge,
                        };
                        if ball.scratch.is_empty() {
                            ball.scratch = vec![0; (ball.lut.side * ball.lut.side * 4) as usize];
                        }
                        impostor::shade_mirror(&ball.lut, &ball.cube, ball.q, shade, &floor, &mut ball.scratch);
                        let pixels = &ball.scratch;
                        ui.with_texture_pixels(ball.tex, |bytes, _, _, _| bytes.copy_from_slice(&pixels[..bytes.len()]));
                    }
                    _ => {
                        let (lut, cube, q) = (&ball.lut, &ball.cube, ball.q);
                        ui.with_texture_pixels(ball.tex, |bytes, _, _, _| impostor::shade(lut, cube, q, shade, bytes));
                    }
                }
                ball.shaded = Some((ball.q, shade));
                ball.shaded_at = position;
            }
        } else {
            let frame = match a.mode {
                ds::FRAMES_ANGLE => a.selector.as_mut().map_or(0, |s| s.step(angle)) as usize,
                ds::FRAMES_TIME => frames::time_frame(a.clock, a.fps, a.frame_handles.len() as u32) as usize,
                ds::FRAMES_RANGE => frames::range_frame(angle, a.range.0, a.range.1, a.frame_handles.len() as u32) as usize,
                _ => a.frame_index,
            };
            let handle = a.frame_handles[frame.min(a.frame_handles.len() - 1)];
            if handle != a.shown {
                ui.set_image(a.node, handle);
                if a.raised_node != 0 {
                    ui.set_image(a.raised_node, handle);
                }
                a.shown = handle;
            }
            for node in [a.node, a.raised_node] {
                if node != 0 {
                    ui.set_physics_value(node, spec::prop::SCALE_X, scale);
                    ui.set_physics_value(node, spec::prop::SCALE_Y, scale);
                }
            }
        }
        if a.rotate {
            ui.set_physics_value(a.node, spec::prop::ROTATE, angle);
        }
        if a.ball.is_none() && brightness < 1.0 {
            visible = visible && brightness > 0.0;
        }
        let glow = a.lamp.as_mut().map_or(1.0, |l| l.step(dt));
        // A shown layer keeps its draw operation (DRAWN): an unlit lamp or a
        // faded actor changes its box, not the draw list.
        let opacity = if visible { (glow * a.opacity * if a.ball.is_none() { brightness } else { 1.0 }).max(DRAWN) } else { 0.0 };
        let jolt = a.shake.step(dt).unwrap_or((0.0, 0.0));
        // A raised actor shows its raised node; the other stays drawn at DRAWN.
        let (low, high) = if a.raised { (opacity.min(DRAWN), opacity) } else { (opacity, opacity.min(DRAWN)) };
        for (node, alpha) in [(a.node, low), (a.raised_node, high)] {
            if node != 0 {
                ui.set_physics_value(node, spec::prop::TRANSLATE_X, position.0 + jolt.0 - a.w * 0.5);
                ui.set_physics_value(node, spec::prop::TRANSLATE_Y, position.1 + jolt.1 - a.h * 0.5);
                ui.set_physics_value(node, spec::prop::OPACITY, alpha);
            }
        }
        if a.shadow_node != 0 {
            let (w, h) = a.shadow_size;
            ui.set_physics_value(a.shadow_node, spec::prop::TRANSLATE_X, position.0 + a.shadow_offset.0 * lift.1 - w * 0.5);
            ui.set_physics_value(a.shadow_node, spec::prop::TRANSLATE_Y, position.1 + a.shadow_offset.1 * lift.1 - h * 0.5);
            let shadow = if visible { (a.shadow_opacity * shadow_keep).max(DRAWN) } else { 0.0 };
            ui.set_physics_value(a.shadow_node, spec::prop::OPACITY, shadow);
        }
    }

    fn present_particles(&mut self, ui: &mut Ui, p: &mut Particles) {
        if !p.ready {
            let mut textures = Vec::new();
            for (k, v) in pairs(&p.params) {
                if k == ps::KEY_TEXTURE {
                    let Some(h) = self.image(Some(v as u32)) else { return };
                    textures.push(h);
                }
            }
            let Some(&first) = textures.first() else { return };
            let Some((w, h)) = texture_size(ui, first) else { return };
            let mut params = self.translate(&p.params);
            // A pool with minOpacity draws its idle nodes from the start.
            let rest = pairs(&p.params).filter(|(k, _)| *k == ps::KEY_MIN_OPACITY).map(|(_, v)| v as f32).last().unwrap_or(0.0).clamp(0.0, 1.0);
            for _ in 0..p.count {
                let node = ui.create_node(spec::NodeType::Image as u8);
                absolute(ui, node, 0.0, 0.0, w, h);
                ui.set_image(node, first);
                ui.set_physics_value(node, spec::prop::OPACITY, rest);
                self.add_layer(ui, node, p.z);
                p.nodes.push(node);
                params.extend_from_slice(&[ps::KEY_VIEW as f64, node as f64]);
            }
            p.emitter = self.physics.create(ps::KIND_EMITTER, &params);
            p.ready = true;
        }
        if p.emitter != 0 {
            let camera = p.projection.as_ref().and_then(|pr| self.camera(pr.camera));
            for mut b in p.pending.drain(..) {
                if let (Some(pr), Some(camera)) = (p.projection.as_ref(), camera.as_ref()) {
                    // A world point: burst where the camera shows it, with
                    // speeds scaled by depth like the actors.
                    let Some(at) = camera.project(b[0] as f32, b[1] as f32, b[6] as f32) else { continue };
                    let (_, scale) = pr.level(at.w);
                    // Inside the screen, so the particles stay in the draw list.
                    let (vw, vh) = ui.viewport();
                    b[0] = at.x.clamp(8.0, (vw - 8.0).max(8.0)) as f64;
                    b[1] = at.y.clamp(8.0, (vh - 8.0).max(8.0)) as f64;
                    b[5] *= scale as f64;
                }
                self.physics.apply(&[p.emitter as f64, ps::CMD_BURST as f64, 6.0, b[0], b[1], b[2], b[3], b[4], b[5]]);
            }
        }
    }

    /// The explicit stage shake (`CMD_SHAKE`): every layer moves, so every
    /// frame it lasts repaints the whole stage.
    fn present_shake(&mut self, ui: &mut Ui, dt: f32) {
        if self.stage == 0 {
            return;
        }
        if let Some((x, y)) = self.shake.step(dt) {
            ui.set_physics_value(self.stage, spec::prop::TRANSLATE_X, x);
            ui.set_physics_value(self.stage, spec::prop::TRANSLATE_Y, y);
        }
    }
}

/// An absolutely positioned box that touches pass through.
fn absolute(ui: &mut Ui, node: i32, x: f32, y: f32, w: f32, h: f32) {
    ui.set_prop(node, spec::prop::POS_TYPE, spec::PosType::Absolute as u32 as f64);
    ui.set_prop(node, spec::prop::INSET_L, x as f64);
    ui.set_prop(node, spec::prop::INSET_T, y as f64);
    ui.set_prop(node, spec::prop::WIDTH, w as f64);
    ui.set_prop(node, spec::prop::HEIGHT, h as f64);
    ui.set_prop(node, spec::prop::HIT_PASS, 1.0);
}

fn decode(ui: &Ui, handle: i32) -> Option<Rgba> {
    let view = ui.texture(handle)?;
    Rgba::decode(view.pixels, view.w, view.h, view.psm, view.palette)
}

fn texture_size(ui: &Ui, handle: i32) -> Option<(f32, f32)> {
    ui.texture(handle).map(|v| (v.w as f32, v.h as f32))
}

impl pocketjs_core::Physics for Diorama {
    fn is_idle(&self) -> bool {
        self.physics.is_idle()
    }
    fn step(&mut self, dt: f32, tree: &mut Tree, aux_root: i32) {
        self.physics.step(dt, tree, aux_root);
    }
    fn create(&mut self, kind: u32, params: &[f64]) -> i32 {
        self.physics.create(kind, params)
    }
    fn apply(&mut self, records: &[f64]) {
        if records.len() >= 3 && records[0] == 0.0 && records[1] == ps::CMD_TAPE as f64 && records[2] == 0.0 {
            self.tape(&records[3..]);
        } else {
            self.physics.apply(records);
        }
    }
    fn destroy(&mut self, handle: i32, tree: &mut Tree) {
        self.physics.destroy(handle, tree);
    }
    fn take_events(&mut self, out: &mut Vec<f64>) {
        self.physics.take_events(out);
        for record in out.chunks_exact_mut(ps::EVENT_WORDS) {
            record[1] = self.id_of(record[1]);
            record[2] = self.id_of(record[2]);
        }
    }
    fn has_events(&self) -> bool {
        self.physics.has_events()
    }
    fn query(&self, query: u32, handle: i32, a: f64, b: f64, c: f64, d: f64) -> f64 {
        self.physics.query(query, handle, a, b, c, d)
    }
    fn input(&mut self, channel: u32, values: &[f32]) {
        self.physics.input(channel, values);
    }
    fn has_scene(&self) -> bool {
        self.objects.iter().any(|o| o.is_some()) || !self.doomed_nodes.is_empty() || !self.doomed_textures.is_empty() || self.shake.amplitude > 0.0
    }
    fn present(&mut self, ui: &mut Ui) {
        let dt = ui.tick_seconds();
        self.clock += dt;
        for node in self.doomed_nodes.drain(..) {
            ui.destroy_node(node);
            self.layers.retain(|l| l.node != node);
        }
        for tex in self.doomed_textures.drain(..) {
            ui.free_texture(tex);
        }
        let mut events = self.physics.tick_events().to_vec();
        for cue in self.cues.drain(..) {
            events.extend_from_slice(&cue);
        }
        let strikes = self.present_strikers(dt);
        events.extend_from_slice(&strikes);
        let bursts = self.react(&events);
        for (id, burst) in bursts {
            if let Some(Entry::Object(slot)) = self.ids.get(&id).copied() {
                if let Some(Some(Object::Particles(p))) = self.objects.get_mut(slot) {
                    p.pending.push(burst);
                }
            }
        }
        for slot in 0..self.objects.len() {
            let Some(mut object) = self.objects[slot].take() else { continue };
            match &mut object {
                Object::Plate(p) => self.present_plate(ui, p),
                Object::Actor(a) => self.present_actor(ui, a, dt),
                Object::Particles(p) => self.present_particles(ui, p),
                Object::Counter(c) => self.present_counter(ui, c, dt),
                _ => {}
            }
            // An object the tape removed while presenting stays removed.
            if self.objects[slot].is_none() {
                self.objects[slot] = Some(object);
            }
        }
        for event in self.pending_events.drain(..) {
            self.physics.push_event(&event);
        }
        self.present_shake(ui, dt);
    }
    fn take_feedback(&mut self, out: &mut Vec<f32>) {
        out.clear();
        out.append(&mut self.feedback);
    }
}
