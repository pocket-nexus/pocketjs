//! Seek: a body that moves itself toward a target point (contracts/spec/
//! physics.ts `seekSpeed` and `seek`), for characters a game positions with
//! one command per decision instead of one per frame.
//!
//! Each substep the body wants the velocity toward the EFFECTIVE target at
//! min(seekSpeed, √(2 · seekAccel · distance), distance / h) — the speed
//! from which it can stop in the remaining distance, and no more than covers
//! it in the substep — and its velocity moves toward that by at most
//! seekAccel · h. The effective target is the target plus the world's
//! gravity times (seekTiltX, seekTiltY), clamped to the seek bounds: with
//! tilt gravity, tilting the device shifts where the body stands. Without a
//! target (`seek` with NaN x) the body brakes to rest at seekAccel.

use pocketjs_core::fmath::{clampf, maxf, minf, sqrtf};
use pocketjs_core::spec::physics as ps;

use super::{f, pairs, V2};

#[derive(Clone, Copy, Debug)]
pub(crate) struct Seek {
    pub(crate) target: Option<V2>,
    speed: f32,
    accel: f32,
    tilt: V2,
    lo: V2,
    hi: V2,
}

impl Seek {
    /// The seek of a body created with seekSpeed > 0, or None.
    pub(crate) fn parse(params: &[f64]) -> Option<Seek> {
        let mut s = Seek { target: None, speed: 0.0, accel: 1.0e9, tilt: V2::ZERO, lo: V2::new(-1.0e9, -1.0e9), hi: V2::new(1.0e9, 1.0e9) };
        for (key, v) in pairs(params) {
            let x = f(v);
            match key {
                ps::KEY_SEEK_SPEED => s.speed = maxf(0.0, x),
                ps::KEY_SEEK_ACCEL => s.accel = maxf(0.0, x),
                ps::KEY_SEEK_TILT_X => s.tilt.x = x,
                ps::KEY_SEEK_TILT_Y => s.tilt.y = x,
                ps::KEY_SEEK_MIN_X => s.lo.x = x,
                ps::KEY_SEEK_MAX_X => s.hi.x = x,
                ps::KEY_SEEK_MIN_Y => s.lo.y = x,
                ps::KEY_SEEK_MAX_Y => s.hi.y = x,
                _ => {}
            }
        }
        (s.speed > 0.0).then_some(s)
    }

    /// The target with the gravity offset, inside the bounds.
    pub(crate) fn effective(&self, target: V2, gravity: V2) -> V2 {
        let t = V2::new(target.x + gravity.x * self.tilt.x, target.y + gravity.y * self.tilt.y);
        V2::new(clampf(t.x, self.lo.x, maxf(self.lo.x, self.hi.x)), clampf(t.y, self.lo.y, maxf(self.lo.y, self.hi.y)))
    }

    /// The velocity after one substep of `h` seconds at `p` moving at `v`.
    pub(crate) fn velocity(&self, p: V2, v: V2, gravity: V2, h: f32) -> V2 {
        let want = match self.target {
            Some(target) => {
                let d = self.effective(target, gravity).sub(p);
                let distance = d.len();
                if distance > 1.0e-5 {
                    // No faster than covers the distance in this substep, so
                    // the arrival does not overshoot and chatter.
                    let speed = minf(minf(self.speed, sqrtf(2.0 * self.accel * distance)), distance / h);
                    d.mul(speed / distance)
                } else {
                    V2::ZERO
                }
            }
            None => V2::ZERO,
        };
        let dv = want.sub(v);
        let limit = self.accel * h;
        let len = dv.len();
        if len > limit && len > 0.0 {
            v.add(dv.mul(limit / len))
        } else {
            want
        }
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use pocketjs_core::spec::physics as ps;
    use pocketjs_core::tree::Tree;

    use crate::Physics;

    fn setup(extra: &[(u32, f64)]) -> (Physics, i32, i32) {
        let mut p = Physics::new();
        let w = p.create(ps::KIND_WORLD, &[ps::KEY_GRAVITY_X as f64, 0.0, ps::KEY_GRAVITY_Y as f64, 0.0]);
        let mut params: Vec<f64> = alloc::vec![
            ps::KEY_WORLD as f64,
            w as f64,
            ps::KEY_SHAPE as f64,
            ps::SHAPE_CIRCLE as f64,
            ps::KEY_RADIUS as f64,
            0.3,
            ps::KEY_GRAVITY_SCALE as f64,
            0.0,
            ps::KEY_LINEAR_DAMPING as f64,
            0.0,
            ps::KEY_SEEK_SPEED as f64,
            5.0,
            ps::KEY_SEEK_ACCEL as f64,
            20.0,
        ];
        for &(k, v) in extra {
            params.extend_from_slice(&[k as f64, v]);
        }
        let b = p.create(ps::KIND_BODY, &params);
        (p, w, b)
    }

    fn run(p: &mut Physics, ticks: usize) -> f32 {
        let mut tree = Tree::new();
        let mut top = 0.0f32;
        for _ in 0..ticks {
            p.step(1.0 / 60.0, &mut tree, 0);
            top = top.max(p.query(ps::QUERY_SPEED, 0, 0.0, 0.0, 0.0, 0.0) as f32);
        }
        top
    }

    fn x(p: &Physics, b: i32) -> f32 {
        p.query(ps::QUERY_X, b, 0.0, 0.0, 0.0, 0.0) as f32
    }

    #[test]
    fn a_seeking_body_arrives_at_rest_without_passing_its_top_speed() {
        let (mut p, _, b) = setup(&[]);
        p.apply(&[b as f64, ps::CMD_SEEK as f64, 2.0, 4.0, 0.0]);
        let mut tree = Tree::new();
        let mut top = 0.0f32;
        for _ in 0..180 {
            p.step(1.0 / 60.0, &mut tree, 0);
            top = top.max(p.query(ps::QUERY_SPEED, b, 0.0, 0.0, 0.0, 0.0) as f32);
        }
        assert!((x(&p, b) - 4.0).abs() < 0.01, "x {}", x(&p, b));
        assert!(top <= 5.0 + 1.0e-3 && top > 4.5, "top speed {top}");
        assert!(p.query(ps::QUERY_SPEED, b, 0.0, 0.0, 0.0, 0.0) < 0.05);
        // NaN stops seeking: the body brakes and stays.
        p.apply(&[b as f64, ps::CMD_SEEK as f64, 2.0, -10.0, 0.0]);
        run(&mut p, 20);
        p.apply(&[b as f64, ps::CMD_SEEK as f64, 2.0, f64::NAN, 0.0]);
        let at = x(&p, b);
        run(&mut p, 60);
        assert!(x(&p, b) < at && x(&p, b) > at - 1.5, "brakes within v²/2a");
        let still = x(&p, b);
        run(&mut p, 30);
        assert_eq!(x(&p, b), still);
    }

    #[test]
    fn world_gravity_shifts_the_target_within_the_bounds() {
        let (mut p, w, b) = setup(&[(ps::KEY_SEEK_TILT_X, 2.0), (ps::KEY_SEEK_MIN_X, -3.0), (ps::KEY_SEEK_MAX_X, 3.0)]);
        p.apply(&[b as f64, ps::CMD_SEEK as f64, 2.0, 0.0, 0.0, w as f64, ps::CMD_GRAVITY as f64, 2.0, 0.5, 0.0]);
        run(&mut p, 120);
        assert!((x(&p, b) - 1.0).abs() < 0.01, "0.5 of gravity x moves the target 1: {}", x(&p, b));
        p.apply(&[w as f64, ps::CMD_GRAVITY as f64, 2.0, -4.0, 0.0]);
        run(&mut p, 120);
        assert!((x(&p, b) + 3.0).abs() < 0.01, "clamped to the bounds: {}", x(&p, b));
    }
}
