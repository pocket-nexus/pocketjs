//! Strikers: a swing that hits a ballistic body when it passes a reach
//! point beside another body within a time window (contracts/spec/
//! diorama.ts `striker`, commands `swing` and `arm`, events `strike` and
//! `whiff`).
//!
//! The reach point of a forehand is the striker body's position plus
//! (side · reachX, forward · reachY, reachZ); a backhand mirrors x; a serve
//! uses (side · serveX, forward · reachY, serveZ). A swing opens a window of
//! `window` seconds whose ideal contact is `sweet` seconds after it starts
//! and plays the swing's clip on the striker's actor. While the window is
//! open and the striker is armed, a target whose centre is within
//! `reachRadius` of the reach point — moving toward the striker (its y
//! velocity against `forward`), except for a serve — is struck at the sweet
//! time, or earlier on its last tick inside the reach (when its velocity
//! would carry it out by the next tick): the racket meets the ball as close
//! to the ideal moment as the ball's path allows. The target parks at the
//! contact point until a motion command, and the `strike` event reports the
//! contact and its timing, contact time minus sweet time: negative when the
//! ball passed before the racket's ideal moment (a late swing), positive
//! when it reached the racket after it (an early swing). A window that
//! closes without a strike reports `whiff`.
//!
//! An `auto` striker swings by itself (forehand or backhand, whichever reach
//! point is nearer) once the approaching target comes within `autoRange` of
//! a reach point. The swing kind `auto` of the `swing` command picks the
//! side from where the target will cross the striker's y, extrapolated
//! along its velocity.

use pocketjs_core::fmath::sqrtf;
use pocketjs_core::spec::diorama as ds;

/// A swing in progress.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Swing {
    pub kind: u32,
    pub t: f32,
}

/// A striker as the creation keys set it, and its swing.
#[derive(Clone, Debug, PartialEq)]
pub struct Striker {
    /// The striker's client id, for its events.
    pub id: u32,
    pub body: u32,
    pub target: u32,
    pub actor: u32,
    pub reach: (f32, f32, f32),
    pub radius: f32,
    pub serve: (f32, f32),
    pub window: f32,
    pub sweet: f32,
    pub side: f32,
    pub forward: f32,
    /// Clips of the actor for forehand, backhand and serve.
    pub clips: [u32; 3],
    pub auto: bool,
    pub auto_range: f32,
    pub armed: bool,
    pub swing: Option<Swing>,
    /// A `swing` command waiting for the next tick.
    pub pending: Option<u32>,
}

fn client(v: f64) -> u32 {
    if (1.0..=ds::MAX_ID as f64).contains(&v) {
        v as u32
    } else {
        0
    }
}

impl Striker {
    pub fn parse(pairs: impl Iterator<Item = (u32, f64)>) -> Striker {
        let mut s = Striker {
            id: 0,
            body: 0,
            target: 0,
            actor: 0,
            reach: (0.8, 0.0, 1.0),
            radius: 0.7,
            serve: (0.3, 2.6),
            window: 0.35,
            sweet: 0.15,
            side: 1.0,
            forward: -1.0,
            clips: [1, 2, 3],
            auto: false,
            auto_range: 1.6,
            armed: true,
            swing: None,
            pending: None,
        };
        for (k, v) in pairs {
            let x = v as f32;
            match k {
                ds::KEY_BODY => s.body = client(v),
                ds::KEY_TARGET => s.target = client(v),
                ds::KEY_ACTOR => s.actor = client(v),
                ds::KEY_REACH_X => s.reach.0 = x,
                ds::KEY_REACH_Y => s.reach.1 = x,
                ds::KEY_REACH_Z => s.reach.2 = x,
                ds::KEY_REACH_RADIUS => s.radius = x.max(0.0),
                ds::KEY_SERVE_X => s.serve.0 = x,
                ds::KEY_SERVE_Z => s.serve.1 = x,
                ds::KEY_WINDOW => s.window = x.max(0.0),
                ds::KEY_SWEET => s.sweet = x,
                ds::KEY_SIDE => s.side = if x < 0.0 { -1.0 } else { 1.0 },
                ds::KEY_FORWARD => s.forward = if x < 0.0 { -1.0 } else { 1.0 },
                ds::KEY_FORE_CLIP => s.clips[0] = v.max(0.0) as u32,
                ds::KEY_BACK_CLIP => s.clips[1] = v.max(0.0) as u32,
                ds::KEY_SERVE_CLIP => s.clips[2] = v.max(0.0) as u32,
                ds::KEY_AUTO => s.auto = v != 0.0,
                ds::KEY_AUTO_RANGE => s.auto_range = x.max(0.0),
                _ => {}
            }
        }
        s
    }

    /// The reach point of a swing `kind` for a striker body at (x, y).
    pub fn reach_point(&self, kind: u32, x: f32, y: f32) -> (f32, f32, f32) {
        match kind {
            ds::SWING_SERVE => (x + self.side * self.serve.0, y + self.forward * self.reach.1, self.serve.1),
            ds::SWING_BACK => (x - self.side * self.reach.0, y + self.forward * self.reach.1, self.reach.2),
            _ => (x + self.side * self.reach.0, y + self.forward * self.reach.1, self.reach.2),
        }
    }

    /// The clip of a resolved swing kind.
    pub fn clip(&self, kind: u32) -> u32 {
        match kind {
            ds::SWING_BACK => self.clips[1],
            ds::SWING_SERVE => self.clips[2],
            _ => self.clips[0],
        }
    }

    /// Forehand or backhand for a target at `t` moving at `v`, from where it
    /// will cross the striker's y.
    pub fn side_for(&self, body: (f32, f32), t: (f32, f32), v: (f32, f32)) -> u32 {
        let mut x = t.0;
        if v.1.abs() > 1.0e-3 {
            let time = (body.1 - t.1) / v.1;
            if time > 0.0 {
                x = t.0 + v.0 * time;
            }
        }
        if (x - body.0) * self.side >= 0.0 {
            ds::SWING_FORE
        } else {
            ds::SWING_BACK
        }
    }
}

/// What one tick of a striker produced.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Outcome {
    None,
    /// A swing started: play this clip.
    Swing(u32),
    /// The target struck at the given timing (seconds from the sweet time).
    Strike(f32),
    /// The window closed without a strike.
    Whiff,
}

/// The kinematics a tick needs: the striker body's ground position, the
/// target's position, height and velocity (vx, vy, vz).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Scene {
    pub body: (f32, f32),
    pub target: (f32, f32, f32),
    pub velocity: (f32, f32, f32),
}

fn distance(a: (f32, f32, f32), b: (f32, f32, f32)) -> f32 {
    let (dx, dy, dz) = (a.0 - b.0, a.1 - b.1, a.2 - b.2);
    sqrtf(dx * dx + dy * dy + dz * dz)
}

/// One tick of `s` (after the physics step); `dt` is the tick length.
/// A swing that starts and strikes in the same tick reports the strike; its
/// clip is in `started`.
pub fn tick(s: &mut Striker, scene: Option<Scene>, dt: f32, started: &mut Option<u32>) -> Outcome {
    let Some(scene) = scene else {
        s.pending = None;
        s.swing = None;
        return Outcome::None;
    };
    let approaching = scene.velocity.1 * s.forward < 0.0;
    if let Some(kind) = s.pending.take() {
        let kind = if kind == ds::SWING_AUTO { s.side_for(scene.body, (scene.target.0, scene.target.1), (scene.velocity.0, scene.velocity.1)) } else { kind };
        s.swing = Some(Swing { kind, t: 0.0 });
        *started = Some(s.clip(kind));
    } else if s.auto && s.armed && s.swing.is_none() && approaching {
        let fore = distance(scene.target, s.reach_point(ds::SWING_FORE, scene.body.0, scene.body.1));
        let back = distance(scene.target, s.reach_point(ds::SWING_BACK, scene.body.0, scene.body.1));
        if fore.min(back) < s.auto_range {
            let kind = if fore <= back { ds::SWING_FORE } else { ds::SWING_BACK };
            s.swing = Some(Swing { kind, t: 0.0 });
            *started = Some(s.clip(kind));
        }
    }
    let Some(mut swing) = s.swing else { return Outcome::None };
    let reach = s.reach_point(swing.kind, scene.body.0, scene.body.1);
    let toward = swing.kind == ds::SWING_SERVE || approaching;
    if s.armed && toward && distance(scene.target, reach) < s.radius {
        let v = scene.velocity;
        let next = (scene.target.0 + v.0 * dt, scene.target.1 + v.1 * dt, scene.target.2 + v.2 * dt);
        let leaving = distance(next, reach) >= s.radius;
        if swing.t >= s.sweet || leaving {
            s.swing = None;
            return Outcome::Strike(swing.t - s.sweet);
        }
    }
    swing.t += dt;
    if swing.t > s.window {
        s.swing = None;
        return Outcome::Whiff;
    }
    s.swing = Some(swing);
    if started.is_some() {
        Outcome::Swing(started.unwrap())
    } else {
        Outcome::None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn striker(auto: bool) -> Striker {
        Striker::parse([(ds::KEY_REACH_X, 0.8), (ds::KEY_REACH_Z, 1.0), (ds::KEY_REACH_RADIUS, 0.5), (ds::KEY_AUTO, if auto { 1.0 } else { 0.0 })].into_iter())
    }

    /// A ball 1 m up flying toward +y (toward a striker at y = 12 facing
    /// −y) at 15 m/s, on the forehand line x = 0.8.
    fn incoming(t: f32) -> Scene {
        Scene { body: (0.0, 12.0), target: (0.8, 6.0 + 15.0 * t, 1.0), velocity: (0.0, 15.0, 0.0) }
    }

    #[test]
    fn a_swing_strikes_inside_its_window_with_its_timing() {
        let mut s = striker(false);
        let dt = 1.0 / 60.0;
        // Swing 0.4 s before the ball reaches the reach point (t = 0.4).
        let mut hit = None;
        for i in 0..60 {
            if i == 0 {
                s.pending = Some(ds::SWING_AUTO);
            }
            let mut started = None;
            let out = tick(&mut s, Some(incoming(i as f32 * dt)), dt, &mut started);
            if i == 0 {
                assert_eq!(started, Some(1), "the forehand clip");
            }
            if let Outcome::Strike(timing) = out {
                hit = Some((i, timing));
                break;
            }
        }
        // Too early: the window (0.35 s) closes before the ball is within 0.5.
        assert!(hit.is_none());
        let mut s = striker(false);
        let mut hit = None;
        for i in 0..60 {
            if i == 12 {
                s.pending = Some(ds::SWING_AUTO);
            }
            let mut started = None;
            if let Outcome::Strike(timing) = tick(&mut s, Some(incoming(i as f32 * dt)), dt, &mut started) {
                hit = Some((i, timing));
                break;
            }
        }
        let (tick_at, timing) = hit.expect("a strike");
        // Within 0.5 of y = 12 from t = 0.3667 (tick 22 or, by rounding, 23),
        // after the sweet time of a swing started at tick 12: struck on
        // entry, timing (tick − 12)/60 − 0.15 ≥ 0.
        assert!(tick_at == 22 || tick_at == 23, "{tick_at}");
        assert!((timing - ((tick_at - 12) as f32 / 60.0 - 0.15)).abs() < 1.0e-4, "{timing}");
        // A swing started as the ball enters the reach waits for the sweet
        // time while the ball stays inside, then strikes on time.
        let mut s = striker(false);
        let mut hit = None;
        for i in 0..60 {
            if i == 22 {
                s.pending = Some(ds::SWING_AUTO);
            }
            if let Outcome::Strike(timing) = tick(&mut s, Some(incoming(i as f32 * dt)), dt, &mut None) {
                hit = Some((i, timing));
                break;
            }
        }
        let (tick_at, timing) = hit.expect("a strike");
        // The ball leaves the reach after y = 12.5 (t = 0.433, tick 26): its
        // last tick inside is 25, before the sweet tick 31: a late swing.
        assert_eq!(tick_at, 25);
        assert!((timing - (3.0 / 60.0 - 0.15)).abs() < 1.0e-4, "{timing}");
    }

    #[test]
    fn a_window_without_the_ball_ends_in_a_whiff_and_a_departing_ball_is_left() {
        let mut s = striker(false);
        s.pending = Some(ds::SWING_FORE);
        let away = Scene { body: (0.0, 12.0), target: (0.8, 12.0, 1.0), velocity: (0.0, -15.0, 0.0) };
        let mut outs = alloc::vec::Vec::new();
        for _ in 0..30 {
            outs.push(tick(&mut s, Some(away), 1.0 / 60.0, &mut None));
        }
        assert!(outs.iter().all(|o| !matches!(o, Outcome::Strike(_))));
        assert_eq!(outs.iter().filter(|o| **o == Outcome::Whiff).count(), 1);
    }

    #[test]
    fn auto_swings_on_the_nearer_side_and_disarmed_strikers_do_not() {
        let mut s = striker(true);
        let left = |t: f32| Scene { body: (0.0, 12.0), target: (-0.8, 6.0 + 15.0 * t, 1.0), velocity: (0.0, 15.0, 0.0) };
        let mut started_clip = None;
        let mut struck = false;
        for i in 0..40 {
            let mut started = None;
            let out = tick(&mut s, Some(left(i as f32 / 60.0)), 1.0 / 60.0, &mut started);
            started_clip = started_clip.or(started);
            struck |= matches!(out, Outcome::Strike(_));
        }
        assert_eq!(started_clip, Some(2), "backhand clip");
        assert!(struck);
        let mut s = striker(true);
        s.armed = false;
        for i in 0..40 {
            assert_eq!(tick(&mut s, Some(left(i as f32 / 60.0)), 1.0 / 60.0, &mut None), Outcome::None);
        }
    }

    #[test]
    fn a_serve_strikes_a_ball_at_rest_overhead_at_the_sweet_time() {
        let mut s = striker(false);
        s.pending = Some(ds::SWING_SERVE);
        let tossed = Scene { body: (1.0, 12.0), target: (1.3, 12.0, 2.5), velocity: (0.0, 0.0, 0.0) };
        let mut started = None;
        let mut at = None;
        for i in 0..20 {
            if let Outcome::Strike(timing) = tick(&mut s, Some(tossed), 1.0 / 60.0, &mut started) {
                at = Some((i, timing));
                break;
            }
        }
        assert_eq!(started, Some(3));
        let (i, timing) = at.expect("a strike");
        assert_eq!(i, 9, "the first tick at or after 0.15 s");
        assert!(timing >= 0.0 && timing < 1.0 / 60.0);
    }
}
