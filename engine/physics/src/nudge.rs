//! Nudges: a jolt of the tilt input channel gives the free bodies an impulse
//! (a player shoving a pinball table). The jolt is the latest tilt sample, in
//! board axes, minus a slow one-pole average of the samples (`nudgeSmoothing`,
//! 1/s), in the board plane. When its length passes `nudgeThreshold` g and
//! `nudgeCooldown` seconds have passed since the last nudge, every awake
//! body with mass gets −`nudge` × jolt px/s: the table moves under the bodies,
//! so they move the other way relative to it. Nudges work whether or not
//! tilt gravity is on.

use pocketjs_core::fmath::{exp_neg, maxf, sqrtf};
use pocketjs_core::spec::physics as ps;

#[derive(Clone, Copy)]
pub(super) struct Nudge {
    gain: f32,
    threshold: f32,
    cooldown: f32,
    smoothing: f32,
    slow: Option<[f32; 3]>,
    /// Seconds since the last nudge.
    since: f32,
}

impl Default for Nudge {
    fn default() -> Self {
        Nudge { gain: 0.0, threshold: 0.35, cooldown: 0.3, smoothing: 3.0, slow: None, since: f32::INFINITY }
    }
}

impl Nudge {
    /// A world creation key, if it is one of the nudge keys.
    pub(super) fn param(&mut self, key: u32, v: f32) {
        match key {
            ps::KEY_NUDGE => self.gain = maxf(0.0, v),
            ps::KEY_NUDGE_THRESHOLD => self.threshold = maxf(0.0, v),
            ps::KEY_NUDGE_COOLDOWN => self.cooldown = maxf(0.0, v),
            ps::KEY_NUDGE_SMOOTHING => self.smoothing = maxf(0.0, v),
            _ => {}
        }
    }

    /// One tick of `dt` seconds with the latest board-axis sample: the
    /// velocity change (px/s) to give the bodies and the jolt in g, when the
    /// tick is a nudge.
    pub(super) fn check(&mut self, sample: Option<[f32; 3]>, dt: f32) -> Option<(f32, f32, f32)> {
        self.since += dt;
        let raw = sample?;
        let slow = match self.slow {
            Some(s) => {
                let k = 1.0 - exp_neg(self.smoothing * dt);
                [s[0] + (raw[0] - s[0]) * k, s[1] + (raw[1] - s[1]) * k, s[2] + (raw[2] - s[2]) * k]
            }
            None => raw,
        };
        // The jolt against the average before this sample joined it.
        let before = self.slow.unwrap_or(raw);
        self.slow = Some(slow);
        if !(self.gain > 0.0) {
            return None;
        }
        let (jx, jy) = (raw[0] - before[0], raw[1] - before[1]);
        let jolt = sqrtf(jx * jx + jy * jy);
        if jolt < self.threshold || self.since < self.cooldown {
            return None;
        }
        self.since = 0.0;
        Some((-jx * self.gain, -jy * self.gain, jolt))
    }
}
