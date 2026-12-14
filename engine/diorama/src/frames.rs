//! Frame selection of baked frame sets.
//!
//! An angle frame set holds renders of an object at evenly spaced angles over
//! `period` degrees (the angle after which it looks the same), in one or more
//! blur levels: a level shows the motion blur of a turn rate, with its own
//! frame count. Each tick the selector picks the level from the turn of the
//! tick and the frame of that level nearest the SHOWN phase.
//!
//! The shown phase follows the angle while the turn per tick is at most
//! `follow` degrees. Faster, it advances `follow + reach · (1 − e^((follow −
//! turn) / ease))`, which stays under `follow + reach`: with `follow + reach`
//! below half the period the picture keeps turning forward at every speed and
//! never freezes on a multiple of the period per tick (the stroboscopic
//! standstill of a fast wheel). The counters, the turn rate and the physics
//! use the true angle; only the picture uses the shown phase.
//!
//! A level is entered when the turn per tick reaches `ENTER` of its blur and
//! left when it drops below `LEAVE` of that entry point.

use alloc::vec::Vec;

use pocketjs_core::fmath::{absf, exp_neg};

/// Fraction of a level's blur at which the level is entered.
pub const ENTER: f32 = 0.5;
/// Fraction of the entry point below which the level is left.
pub const LEAVE: f32 = 0.85;

/// One blur level: the turn per tick (degrees) its frames are blurred over,
/// and its frame count.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Level {
    pub turn: f32,
    pub frames: u32,
}

/// The angle selector's parameters and state.
#[derive(Clone, Debug)]
pub struct AngleFrames {
    levels: Vec<Level>,
    period: f32,
    follow: f32,
    reach: f32,
    ease: f32,
    level: usize,
    phase: f32,
    last: Option<f32>,
}

impl AngleFrames {
    /// `levels` in increasing turn order; an empty list is one level of
    /// `frames` frames.
    pub fn new(levels: Vec<Level>, frames: u32, period: f32, follow: f32, reach: f32, ease: f32) -> AngleFrames {
        let levels = if levels.is_empty() { alloc::vec![Level { turn: 0.0, frames: frames.max(1) }] } else { levels };
        AngleFrames {
            levels,
            period: if period > 0.0 { period } else { 360.0 },
            follow: follow.max(0.0),
            reach: reach.max(0.0),
            ease: if ease > 0.0 { ease } else { 1.0 },
            level: 0,
            phase: 0.0,
            last: None,
        }
    }

    /// The shown phase's advance for a turn of `turn` degrees in one tick.
    pub fn phase_step(&self, turn: f32) -> f32 {
        if turn <= self.follow {
            return turn;
        }
        self.follow + self.reach * (1.0 - exp_neg((turn - self.follow) / self.ease))
    }

    fn pick_level(&mut self, turn: f32) {
        while self.level + 1 < self.levels.len() && turn >= self.levels[self.level + 1].turn * ENTER {
            self.level += 1;
        }
        while self.level > 0 && turn < self.levels[self.level].turn * ENTER * LEAVE {
            self.level -= 1;
        }
    }

    /// Advance to the body angle `angle` (degrees, unwrapped) and return the
    /// frame index, counted over all levels in order.
    pub fn step(&mut self, angle: f32) -> u32 {
        let delta = match self.last {
            Some(last) => angle - last,
            None => {
                self.phase = angle;
                0.0
            }
        };
        self.last = Some(angle);
        let turn = absf(delta);
        self.pick_level(turn);
        let step = self.phase_step(turn);
        self.phase += if delta < 0.0 { -step } else { step };
        self.phase %= self.period;
        if self.phase < 0.0 {
            self.phase += self.period;
        }
        let first: u32 = self.levels[..self.level].iter().map(|l| l.frames).sum();
        let count = self.levels[self.level].frames.max(1);
        let spacing = self.period / count as f32;
        let k = ((self.phase / spacing + 0.5) as u32) % count;
        first + k
    }

    /// The current blur level.
    pub fn level(&self) -> usize {
        self.level
    }

    /// Frames over all levels.
    pub fn total(&self) -> u32 {
        self.levels.iter().map(|l| l.frames).sum()
    }
}

/// A looping animation at `fps`: the frame after `seconds`.
pub fn time_frame(seconds: f32, fps: f32, count: u32) -> u32 {
    if count == 0 || !(fps > 0.0) || !(seconds >= 0.0) {
        return 0;
    }
    ((seconds * fps) as u32) % count
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spinner() -> AngleFrames {
        // The fidget spinner's table: 120° period, six levels.
        let levels = alloc::vec![
            Level { turn: 0.0, frames: 48 },
            Level { turn: 6.0, frames: 40 },
            Level { turn: 12.0, frames: 30 },
            Level { turn: 24.0, frames: 15 },
            Level { turn: 48.0, frames: 12 },
            Level { turn: 72.0, frames: 12 },
        ];
        AngleFrames::new(levels, 0, 120.0, 20.0, 26.0, 50.0)
    }

    #[test]
    fn slow_turns_follow_the_angle_exactly() {
        let mut f = spinner();
        assert_eq!(f.step(0.0), 0);
        assert_eq!(f.step(2.5), 1);
        assert_eq!(f.step(5.0), 2);
    }

    #[test]
    fn levels_enter_at_half_their_blur_and_leave_with_hysteresis() {
        let mut f = spinner();
        let mut angle = 0.0;
        f.step(angle);
        for _ in 0..3 {
            angle += 3.1;
            f.step(angle);
        }
        assert_eq!(f.level(), 1, "3.1°/tick >= 6 · 0.5");
        angle += 2.7;
        f.step(angle);
        assert_eq!(f.level(), 1, "2.7 >= 3 · 0.85 keeps level 1");
        angle += 2.4;
        f.step(angle);
        assert_eq!(f.level(), 0, "2.4 < 2.55 leaves it");
    }

    #[test]
    fn the_shown_phase_never_stands_still_at_multiples_of_the_period() {
        // 1,200 rpm at 60 Hz turns exactly 120° (the period) per tick.
        let mut f = spinner();
        let mut angle = 0.0f32;
        let mut previous = f.step(angle);
        let mut changes = 0;
        for _ in 0..60 {
            angle += 120.0;
            let frame = f.step(angle);
            if frame != previous {
                changes += 1;
            }
            previous = frame;
        }
        assert!(changes >= 55, "frames changed {changes} times in 60 ticks");
        let step = f.phase_step(120.0);
        assert!(step > 40.0 && step < 46.0 && step < 60.0, "step {step}");
    }

    #[test]
    fn time_frames_loop() {
        assert_eq!(time_frame(0.0, 12.0, 4), 0);
        assert_eq!(time_frame(0.26, 12.0, 4), 3);
        assert_eq!(time_frame(0.34, 12.0, 4), 0);
        assert_eq!(time_frame(1.0, 0.0, 4), 0);
    }
}

/// FRAMES_RANGE: the frame of `count` that shows `angle` degrees when the
/// set spans `from` (frame 0) to `to` (the last frame), clamped.
pub fn range_frame(angle: f32, from: f32, to: f32, count: u32) -> u32 {
    if count <= 1 || (to - from).abs() < 1.0e-6 {
        return 0;
    }
    let u = ((angle - from) / (to - from)).clamp(0.0, 1.0);
    ((u * (count - 1) as f32 + 0.5) as u32).min(count - 1)
}

#[cfg(test)]
mod range_tests {
    use super::range_frame;

    #[test]
    fn a_range_set_maps_the_stroke_to_its_frames() {
        // A left flipper: rest 30°, active -30°, 13 frames.
        assert_eq!(range_frame(30.0, 30.0, -30.0, 13), 0);
        assert_eq!(range_frame(-30.0, 30.0, -30.0, 13), 12);
        assert_eq!(range_frame(0.0, 30.0, -30.0, 13), 6);
        assert_eq!(range_frame(45.0, 30.0, -30.0, 13), 0, "clamped");
        assert_eq!(range_frame(-90.0, 30.0, -30.0, 13), 12);
    }
}
