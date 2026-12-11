//! Heights: 2.5D bodies over a ground plane (contracts/spec/physics.ts,
//! `ballistic` and the keys after it).
//!
//! A ballistic body keeps its 2D motion (x, y) and adds a height `z` of its
//! centre above the ground plane z = 0, a vertical velocity `vz` and a
//! TOPSPIN: spin about the horizontal axis across its motion, positive when
//! the top of the body turns toward the direction it travels. Per substep:
//!
//! - topspin decays at `topspinDamping`;
//! - vz gains −(gravityZ + magnus · topspin · |v|) and loses `linearDamping`
//!   like the horizontal velocity, so a topspin ball dips and a backspin
//!   ball floats;
//! - a body whose centre comes down to its radius BOUNCES: vz returns
//!   `groundRestitution` of the impact speed, and a friction impulse across
//!   the contact acts on the slip `|v| − topspin · r` of the bottom point,
//!   at most `groundFriction · (1 + e) · impact`. The impulse slows the
//!   body and adds topspin as for a thin spherical shell (I = 2/3 m r²), so
//!   a topspin ball keeps more of its speed, a backspin ball checks;
//! - a rebound that would rise less than 5 % of the radius ends the
//!   bouncing: the body ROLLS at z = r, losing `groundDamping` of its speed
//!   per second, until a `loft` lifts it.
//!
//! The bounce point is interpolated inside the substep, so a `bounce` event
//! reports where the body touched. Colliders with a `top` are walls of that
//! height for ballistic bodies: a body whose bottom is above the top passes
//! over, a body whose centre is above it grazes the top (it keeps `cordKeep`
//! of its horizontal speed, is lifted and passes over, reported once as
//! `graze`), and a lower body meets the collider as in 2D.

use pocketjs_core::fmath::{clampf, exp_neg, maxf, DEG};
use pocketjs_core::spec::physics as ps;

use super::{f, pairs, V2};

/// Moment of inertia factor of a thin spherical shell: I = SHELL · m · r².
const SHELL: f32 = 2.0 / 3.0;
/// A rebound that would rise less than this share of the radius stops the
/// bouncing.
const SETTLE_HEIGHT: f32 = 0.05;
/// Share of the horizontal speed a graze turns into upward speed, times the
/// share of the speed the graze takes.
const GRAZE_LIFT: f32 = 0.3;

/// Where and how a body came down in the last substep.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Landing {
    pub(crate) at: V2,
    /// Horizontal velocity after the bounce.
    pub(crate) v: V2,
    /// Vertical speed at impact.
    pub(crate) speed: f32,
}

/// The height state of a ballistic body.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Height {
    pub(crate) z: f32,
    pub(crate) vz: f32,
    /// rad/s, positive = the top turns forward.
    pub(crate) topspin: f32,
    restitution: f32,
    friction: f32,
    ground_damping: f32,
    magnus: f32,
    topspin_damping: f32,
    pub(crate) rolling: bool,
    /// The bounce of the last substep, taken by the world for its event.
    pub(crate) landed: Option<Landing>,
    /// Handle of the collider being grazed, until the body leaves it.
    pub(crate) grazing: i32,
}

impl Height {
    /// The height state of a body created with `ballistic` 1, or None.
    pub(crate) fn parse(params: &[f64], radius: f32) -> Option<Height> {
        let mut on = false;
        let mut h = Height {
            z: f32::NAN,
            vz: 0.0,
            topspin: 0.0,
            restitution: 0.7,
            friction: 0.4,
            ground_damping: 0.6,
            magnus: 0.0,
            topspin_damping: 0.0,
            rolling: false,
            landed: None,
            grazing: 0,
        };
        for (key, v) in pairs(params) {
            let x = f(v);
            match key {
                ps::KEY_BALLISTIC => on = v != 0.0,
                ps::KEY_ALTITUDE => h.z = x,
                ps::KEY_VZ => h.vz = x,
                ps::KEY_GROUND_RESTITUTION => h.restitution = clampf(x, 0.0, 1.0),
                ps::KEY_GROUND_FRICTION => h.friction = maxf(0.0, x),
                ps::KEY_GROUND_DAMPING => h.ground_damping = maxf(0.0, x),
                ps::KEY_TOPSPIN => h.topspin = x * DEG,
                ps::KEY_MAGNUS => h.magnus = x,
                ps::KEY_TOPSPIN_DAMPING => h.topspin_damping = maxf(0.0, x),
                _ => {}
            }
        }
        if !on {
            return None;
        }
        h.z = if h.z.is_nan() { radius } else { maxf(h.z, radius) };
        h.rolling = h.z <= radius && h.vz <= 0.0;
        Some(h)
    }

    /// `loft (z, vz, topspin°/s)`: NaN keeps a value.
    pub(crate) fn loft(&mut self, z: f32, vz: f32, topspin: f32, radius: f32) {
        if !z.is_nan() {
            self.z = maxf(z, radius);
        }
        if !vz.is_nan() {
            self.vz = vz;
        }
        if !topspin.is_nan() {
            self.topspin = topspin * DEG;
        }
        self.rolling = self.z <= radius && self.vz <= 0.0;
        self.grazing = 0;
    }

    /// Velocity and spin cleared (teleport, park); the height stays.
    pub(crate) fn stop(&mut self, radius: f32) {
        self.vz = 0.0;
        self.topspin = 0.0;
        self.rolling = self.z <= radius;
        self.grazing = 0;
    }

    /// One substep after the horizontal integration moved the body from
    /// `from` to `to` at velocity `v` (which a bounce changes).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn step(&mut self, v: &mut V2, from: V2, to: V2, h: f32, gravity: f32, damping: f32, radius: f32) {
        self.topspin *= exp_neg(self.topspin_damping * h);
        if self.rolling {
            if self.vz > 0.0 {
                self.rolling = false;
            } else {
                self.z = radius;
                self.vz = 0.0;
                *v = v.mul(exp_neg(self.ground_damping * h));
                if radius > 0.0 {
                    // Rolling without slipping: the bottom point rests.
                    self.topspin = v.len() / radius;
                }
                return;
            }
        }
        let speed = v.len();
        self.vz -= (gravity + self.magnus * self.topspin * speed) * h;
        self.vz *= exp_neg(damping * h);
        let z0 = self.z;
        self.z += self.vz * h;
        if self.z > radius || self.vz >= 0.0 {
            return;
        }
        // Touched down at fraction t of the substep.
        let t = if z0 > self.z { clampf((z0 - radius) / (z0 - self.z), 0.0, 1.0) } else { 1.0 };
        let at = from.add(to.sub(from).mul(t));
        let impact = -self.vz;
        if speed > 1.0e-6 && radius > 0.0 {
            let dir = v.mul(1.0 / speed);
            let slip = speed - self.topspin * radius;
            let limit = self.friction * (1.0 + self.restitution) * impact;
            // Rolling is reached after an impulse of slip / (1 + 1/SHELL).
            let j = clampf(slip / (1.0 + 1.0 / SHELL), -limit, limit);
            *v = dir.mul(speed - j);
            self.topspin += j / (SHELL * radius);
        }
        self.z = radius;
        self.vz = impact * self.restitution;
        if self.vz * self.vz < 2.0 * gravity * SETTLE_HEIGHT * radius {
            self.vz = 0.0;
            self.rolling = true;
        }
        self.landed = Some(Landing { at, v: *v, speed: impact });
    }

    /// A graze of a collider top: keep `keep` of the horizontal speed and
    /// turn part of the loss into upward speed. Returns the speed before.
    pub(crate) fn graze(&mut self, v: &mut V2, keep: f32) -> f32 {
        let speed = v.len();
        *v = v.mul(keep);
        self.vz = maxf(self.vz, 0.0) * keep + (1.0 - keep) * GRAZE_LIFT * speed;
        self.rolling = false;
        speed
    }
}

/// The `top` of a collider for ballistic bodies (0 = unbounded).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Top {
    pub(crate) height: f32,
    pub(crate) keep: f32,
}

impl Top {
    pub(crate) fn parse(params: &[f64]) -> Top {
        let mut t = Top { height: 0.0, keep: 0.6 };
        for (key, v) in pairs(params) {
            match key {
                ps::KEY_TOP => t.height = maxf(0.0, f(v)),
                ps::KEY_CORD_KEEP => t.keep = clampf(f(v), 0.0, 1.0),
                _ => {}
            }
        }
        t
    }
}

/// How a ballistic body meets a collider with a top this substep.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Over {
    /// Its bottom is above the top, or it grazes: no 2D contact.
    Pass,
    /// It first touches the top this substep: slow it and report.
    Graze,
    /// Below the top: the 2D contact runs.
    Block,
}

/// Classify a body at height `z` with `radius` against a top. `touching` is
/// whether its circle overlaps the collider's geometry; `grazing` whether
/// it was already grazing this collider.
pub(crate) fn over(top: &Top, z: f32, radius: f32, touching: bool, grazing: bool) -> Over {
    if z - radius >= top.height {
        Over::Pass
    } else if z >= top.height {
        if touching && !grazing {
            Over::Graze
        } else {
            Over::Pass
        }
    } else {
        Over::Block
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec;
    use alloc::vec::Vec;

    use pocketjs_core::spec::physics as ps;
    use pocketjs_core::tree::Tree;

    use crate::Physics;

    const DT: f32 = 1.0 / 60.0;

    fn world(p: &mut Physics, gravity_z: f64) -> i32 {
        p.create(ps::KIND_WORLD, &[ps::KEY_GRAVITY_X as f64, 0.0, ps::KEY_GRAVITY_Y as f64, 0.0, ps::KEY_GRAVITY_Z as f64, gravity_z, ps::KEY_SUBSTEPS as f64, 4.0])
    }

    fn ball(p: &mut Physics, w: i32, extra: &[(u32, f64)]) -> i32 {
        let mut params = vec![
            ps::KEY_WORLD as f64,
            w as f64,
            ps::KEY_SHAPE as f64,
            ps::SHAPE_CIRCLE as f64,
            ps::KEY_RADIUS as f64,
            0.04,
            ps::KEY_BALLISTIC as f64,
            1.0,
            ps::KEY_LINEAR_DAMPING as f64,
            0.0,
        ];
        for &(k, v) in extra {
            params.extend_from_slice(&[k as f64, v]);
        }
        p.create(ps::KIND_BODY, &params)
    }

    fn q(p: &Physics, query: u32, h: i32) -> f32 {
        p.query(query, h, 0.0, 0.0, 0.0, 0.0) as f32
    }

    fn run(p: &mut Physics, ticks: usize) -> Vec<[f64; 8]> {
        let mut tree = Tree::new();
        let mut out = Vec::new();
        let mut buf = Vec::new();
        for _ in 0..ticks {
            p.step(DT, &mut tree, 0);
            p.take_events(&mut buf);
            out.extend(buf.as_chunks::<8>().0.iter().copied());
        }
        out
    }

    #[test]
    fn a_ballistic_body_follows_the_parabola_and_reports_where_it_lands() {
        let mut p = Physics::new();
        let w = world(&mut p, 9.81);
        // From z = 1 at 10 m/s across and 4 m/s up.
        let b = ball(&mut p, w, &[(ps::KEY_ALTITUDE, 1.0), (ps::KEY_VX, 10.0), (ps::KEY_VZ, 4.0), (ps::KEY_GROUND_RESTITUTION, 0.75)]);
        run(&mut p, 30);
        // After 0.5 s: z = 1 + 4·0.5 − 9.81/2·0.25 = 1.774.
        let z = q(&p, ps::QUERY_ALTITUDE, b);
        assert!((z - 1.774).abs() < 0.02, "z {z}");
        assert!((q(&p, ps::QUERY_X, b) - 5.0).abs() < 0.01);
        let events = run(&mut p, 60);
        let bounce = events.iter().find(|e| e[0] as u32 == ps::EVENT_BOUNCE).expect("a bounce");
        // It lands when 1 + 4t − 4.905t² = 0.04: t = 1.0058 s, x = 10.058.
        assert!((bounce[3] - 10.058).abs() < 0.02, "landing x {}", bounce[3]);
        assert_eq!(bounce[2], 0.0, "no landing zone");
        let impact = 4.0 - 9.81 * 1.0058;
        assert!((bounce[7] + impact).abs() < 0.05, "impact speed {}", bounce[7]);
        assert_eq!(bounce[1] as i32, b);
    }

    #[test]
    fn bounces_lose_height_and_end_in_a_roll() {
        let mut p = Physics::new();
        let w = world(&mut p, 9.81);
        let b = ball(&mut p, w, &[(ps::KEY_ALTITUDE, 2.0), (ps::KEY_GROUND_RESTITUTION, 0.6)]);
        let events = run(&mut p, 600);
        let bounces: Vec<f64> = events.iter().filter(|e| e[0] as u32 == ps::EVENT_BOUNCE).map(|e| e[7]).collect();
        assert!(bounces.len() >= 4, "{bounces:?}");
        // Each impact is 0.6 of the previous (the substep's discretisation
        // shows in the last, lowest bounces).
        for pair in bounces[..4].windows(2) {
            assert!((pair[1] / pair[0] - 0.6).abs() < 0.02, "{bounces:?}");
        }
        assert!(bounces.windows(2).all(|p| p[1] < p[0]));
        assert_eq!(q(&p, ps::QUERY_VZ, b), 0.0);
        assert!((q(&p, ps::QUERY_ALTITUDE, b) - 0.04).abs() < 1.0e-6, "rests on its radius");
    }

    #[test]
    fn topspin_keeps_speed_through_the_bounce_and_backspin_checks() {
        let after = |topspin: f64| {
            let mut p = Physics::new();
            let w = world(&mut p, 9.81);
            ball(&mut p, w, &[(ps::KEY_ALTITUDE, 0.5), (ps::KEY_VX, 15.0), (ps::KEY_VZ, -6.0), (ps::KEY_TOPSPIN, topspin), (ps::KEY_GROUND_FRICTION, 0.8)]);
            let events = run(&mut p, 30);
            let bounce = events.iter().find(|e| e[0] as u32 == ps::EVENT_BOUNCE).copied().expect("bounce");
            bounce[5]
        };
        let flat = after(0.0);
        let top = after(12000.0);
        let back = after(-12000.0);
        // Flat at 15 m/s: the slip impulse 15 / 2.5 = 6 is under the limit
        // 0.8 · 1.7 · 6, so it leaves rolling at 9 m/s.
        assert!((flat - 9.0).abs() < 0.05, "a flat ball slows to rolling: {flat}");
        assert!(top > flat + 1.0, "topspin keeps speed: {top} vs {flat}");
        assert!(back < flat - 1.0, "backspin checks: {back} vs {flat}");
    }

    #[test]
    fn magnus_makes_a_topspin_ball_land_shorter() {
        let landing = |topspin: f64| {
            let mut p = Physics::new();
            let w = world(&mut p, 9.81);
            ball(&mut p, w, &[(ps::KEY_ALTITUDE, 1.0), (ps::KEY_VX, 20.0), (ps::KEY_VZ, 3.0), (ps::KEY_TOPSPIN, topspin), (ps::KEY_MAGNUS, 0.0006)]);
            let events = run(&mut p, 120);
            events.iter().find(|e| e[0] as u32 == ps::EVENT_BOUNCE).map(|e| e[3]).expect("bounce")
        };
        let flat = landing(0.0);
        let top = landing(15000.0);
        let back = landing(-15000.0);
        assert!(top < flat - 1.0 && back > flat + 1.0, "top {top}, flat {flat}, back {back}");
    }

    #[test]
    fn the_highest_landing_zone_containing_the_bounce_is_reported() {
        let mut p = Physics::new();
        let w = world(&mut p, 9.81);
        let zone = |p: &mut Physics, x: f64, hw: f64, landing: f64| {
            p.create(
                ps::KIND_ZONE,
                &[ps::KEY_WORLD as f64, w as f64, ps::KEY_SHAPE as f64, ps::SHAPE_BOX as f64, ps::KEY_X as f64, x, ps::KEY_Y as f64, 0.0, ps::KEY_HALF_WIDTH as f64, hw, ps::KEY_HALF_HEIGHT as f64, 5.0, ps::KEY_LANDING as f64, landing],
            )
        };
        let half = zone(&mut p, 5.0, 5.0, 1.0);
        let boxed = zone(&mut p, 3.0, 1.0, 2.0);
        let _ignored = zone(&mut p, 3.0, 1.0, 0.0);
        let land_at = |p: &mut Physics, x: f64| {
            let b = ball(p, w, &[(ps::KEY_X, x), (ps::KEY_ALTITUDE, 0.5)]);
            let e = run(p, 40).into_iter().find(|e| e[0] as u32 == ps::EVENT_BOUNCE).expect("bounce");
            p.destroy(b, &mut Tree::new());
            e[2] as i32
        };
        assert_eq!(land_at(&mut p, 3.0), boxed);
        assert_eq!(land_at(&mut p, 7.0), half);
        assert_eq!(land_at(&mut p, -1.0), 0);
    }

    /// A net: a thin box across y = 0 with a top at 0.9.
    fn net(p: &mut Physics, w: i32) -> i32 {
        p.create(
            ps::KIND_COLLIDER,
            &[
                ps::KEY_WORLD as f64,
                w as f64,
                ps::KEY_SHAPE as f64,
                ps::SHAPE_BOX as f64,
                ps::KEY_X as f64,
                0.0,
                ps::KEY_Y as f64,
                0.0,
                ps::KEY_HALF_WIDTH as f64,
                6.0,
                ps::KEY_HALF_HEIGHT as f64,
                0.1,
                ps::KEY_TOP as f64,
                0.9,
                ps::KEY_CORD_KEEP as f64,
                0.5,
                ps::KEY_RESTITUTION as f64,
                0.05,
            ],
        )
    }

    /// A ball fired at the net from y = 3 at 15 m/s toward −y, its height
    /// at the net set by `z` (vz = 0, no gravity).
    fn at_net(z: f64) -> (Physics, i32, i32, Vec<[f64; 8]>) {
        let mut p = Physics::new();
        let w = world(&mut p, 0.0);
        let n = net(&mut p, w);
        let b = ball(&mut p, w, &[(ps::KEY_Y, 3.0), (ps::KEY_VY, -15.0), (ps::KEY_ALTITUDE, z), (ps::KEY_HIT_SPEED, 1.0), (ps::KEY_RESTITUTION, 0.1)]);
        let events = run(&mut p, 30);
        (p, n, b, events)
    }

    #[test]
    fn a_ball_above_the_net_passes_untouched() {
        let (p, _, b, events) = at_net(1.2);
        assert!(q(&p, ps::QUERY_Y, b) < -3.0);
        assert!((q(&p, ps::QUERY_VY, b) + 15.0).abs() < 1.0e-3);
        assert!(events.iter().all(|e| e[0] as u32 != ps::EVENT_GRAZE && e[0] as u32 != ps::EVENT_HIT));
    }

    #[test]
    fn a_ball_at_the_cord_grazes_it_once_and_drops_over_slowed() {
        let (p, n, b, events) = at_net(0.92);
        let grazes: Vec<_> = events.iter().filter(|e| e[0] as u32 == ps::EVENT_GRAZE).collect();
        assert_eq!(grazes.len(), 1, "{events:?}");
        assert_eq!((grazes[0][1] as i32, grazes[0][2] as i32), (b, n));
        assert!((grazes[0][7] - 15.0).abs() < 0.01);
        assert!(q(&p, ps::QUERY_Y, b) < 0.0, "it went over");
        assert!((q(&p, ps::QUERY_VY, b) + 7.5).abs() < 0.01, "half the speed kept");
        assert!(q(&p, ps::QUERY_VZ, b) > 2.0, "lifted");
    }

    #[test]
    fn a_ball_below_the_cord_is_stopped_by_the_net() {
        let (p, n, b, events) = at_net(0.5);
        let hit = events.iter().find(|e| e[0] as u32 == ps::EVENT_HIT).expect("a hit on the net");
        assert_eq!((hit[1] as i32, hit[2] as i32), (b, n));
        assert!(q(&p, ps::QUERY_Y, b) > 0.0, "it stays on its side");
        assert!(q(&p, ps::QUERY_VY, b).abs() < 2.0);
    }

    #[test]
    fn loft_and_park_set_and_clear_the_height_state() {
        let mut p = Physics::new();
        let w = world(&mut p, 9.81);
        let b = ball(&mut p, w, &[]);
        p.apply(&[b as f64, ps::CMD_LOFT as f64, 3.0, 1.0, 5.0, 900.0]);
        assert_eq!(q(&p, ps::QUERY_ALTITUDE, b), 1.0);
        assert_eq!(q(&p, ps::QUERY_VZ, b), 5.0);
        assert!((q(&p, ps::QUERY_TOPSPIN, b) - 900.0).abs() < 0.01);
        run(&mut p, 10);
        assert!(q(&p, ps::QUERY_ALTITUDE, b) > 1.5);
        p.apply(&[b as f64, ps::CMD_PARK as f64, 0.0]);
        let z = q(&p, ps::QUERY_ALTITUDE, b);
        run(&mut p, 10);
        assert_eq!(q(&p, ps::QUERY_ALTITUDE, b), z, "a parked body holds its height");
        // NaN keeps the height; vz wakes it.
        p.apply(&[b as f64, ps::CMD_LOFT as f64, 3.0, f64::NAN, -1.0, f64::NAN]);
        run(&mut p, 1);
        assert!(q(&p, ps::QUERY_ALTITUDE, b) < z);
    }
}
