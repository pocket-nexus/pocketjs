//! Drives: kinematic parts moved toward a target position instead of by
//! forces (`PHYSICS_KEY.drive`). A turn drive rotates its body about the body
//! position (a flipper on its pivot), a slide drive moves it along one axis
//! (a plunger). The drive is at its ACTIVE end while one of its input bits is
//! held (`driveButtons`, read from `PHYSICS_INPUT.buttons` before every tick)
//! or the `drive` command holds it, and returns to REST otherwise.
//!
//! Each substep the drive position u moves toward the target at
//! `stiffness × distance`, capped by `driveSpeed` toward the active end and by
//! `driveReturn` toward rest, and never past the target. The body's velocity
//! or spin is set to that motion, so a contact reads the true velocity of the
//! touched point: v + ω × (point − position). The body is immovable in
//! contacts (no mass), so it hands that velocity to what it meets.

use pocketjs_core::fmath::{absf, clampf, cosf, maxf, sinf, DEG};
use pocketjs_core::spec::physics as ps;

use super::{f, pairs, V2};

#[derive(Clone, Copy, Debug)]
pub(super) struct Drive {
    pub(super) mode: u32,
    /// Input bits that push the drive (PHYSICS_INPUT.buttons).
    pub(super) buttons: u32,
    /// Held by the `drive` command.
    pub(super) held: bool,
    /// The state of the last tick: active or resting.
    pub(super) on: bool,
    rest: f32,
    active: f32,
    speed: f32,
    ret: f32,
    stiffness: f32,
    /// Slide axis (unit) and the position u = 0 stands for.
    axis: V2,
    origin: V2,
    /// Position: degrees (turn) or px along the axis (slide).
    pub(super) u: f32,
}

impl Drive {
    /// The drive of a body's creation params, or None without one. `p` and
    /// `angle` (radians) are the creation pose.
    pub(super) fn parse(params: &[f64], p: V2, angle: f32) -> Option<Drive> {
        let mut mode = ps::DRIVE_NONE;
        let (mut rest, mut active, mut ret) = (None, None, None);
        let mut d = Drive {
            mode: ps::DRIVE_NONE,
            buttons: 0,
            held: false,
            on: false,
            rest: 0.0,
            active: 0.0,
            speed: 1000.0,
            ret: 0.0,
            stiffness: 0.0,
            axis: V2::new(1.0, 0.0),
            origin: p,
            u: 0.0,
        };
        for (key, v) in pairs(params) {
            let x = f(v);
            match key {
                ps::KEY_DRIVE => mode = v as u32,
                ps::KEY_DRIVE_BUTTONS => d.buttons = v as u32,
                ps::KEY_DRIVE_REST => rest = Some(x),
                ps::KEY_DRIVE_ACTIVE => active = Some(x),
                ps::KEY_DRIVE_SPEED => d.speed = maxf(0.0, x),
                ps::KEY_DRIVE_RETURN => ret = Some(maxf(0.0, x)),
                ps::KEY_DRIVE_STIFFNESS => d.stiffness = maxf(0.0, x),
                ps::KEY_DRIVE_ANGLE => d.axis = V2::new(cosf(x * DEG), sinf(x * DEG)),
                _ => {}
            }
        }
        if mode != ps::DRIVE_TURN && mode != ps::DRIVE_SLIDE {
            return None;
        }
        d.mode = mode;
        let initial = if mode == ps::DRIVE_TURN { angle / DEG } else { 0.0 };
        d.rest = rest.unwrap_or(initial);
        d.active = active.unwrap_or(d.rest);
        d.ret = ret.unwrap_or(d.speed);
        d.u = d.rest;
        Some(d)
    }

    /// The body pose at position `u`: (position, angle in radians).
    pub(super) fn pose(&self, angle: f32) -> (V2, f32) {
        match self.mode {
            ps::DRIVE_TURN => (self.origin, self.u * DEG),
            _ => (self.origin.add(self.axis.mul(self.u)), angle),
        }
    }

    /// Whether the inputs hold the drive this tick.
    pub(super) fn wants(&self, buttons: u32) -> bool {
        self.held || self.buttons & buttons != 0
    }

    /// The share of the stroke from rest the drive has reached, 0..1.
    pub(super) fn stroke(&self) -> f32 {
        let span = self.active - self.rest;
        if absf(span) < 1.0e-6 {
            return 0.0;
        }
        clampf((self.u - self.rest) / span, 0.0, 1.0)
    }

    /// The fastest the drive may move this tick with the inputs `on`, in its
    /// units per second.
    pub(super) fn speed_bound(&self, on: bool) -> f32 {
        let target = if on { self.active } else { self.rest };
        if absf(target - self.u) < 1.0e-6 {
            0.0
        } else if on {
            self.speed
        } else {
            self.ret
        }
    }

    /// Advance one substep of `h` seconds: (new position, velocity, angle,
    /// spin) of the body, given its current angle.
    pub(super) fn step(&mut self, h: f32, angle: f32) -> (V2, V2, f32, f32) {
        let target = if self.on { self.active } else { self.rest };
        let cap = if self.on { self.speed } else { self.ret };
        let distance = target - self.u;
        let mut rate = if self.stiffness > 0.0 { self.stiffness * distance } else if distance > 0.0 { cap } else { -cap };
        rate = clampf(rate, -cap, cap);
        if h > 0.0 && absf(rate * h) >= absf(distance) {
            rate = distance / h;
        }
        if absf(distance) < 1.0e-6 {
            rate = 0.0;
        }
        self.u += rate * h;
        let (p, a) = self.pose(angle);
        match self.mode {
            ps::DRIVE_TURN => (p, V2::ZERO, a, rate * DEG),
            _ => (p, self.axis.mul(rate), a, 0.0),
        }
    }
}
