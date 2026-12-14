//! Clips: named runs of an actor's frames played at a rate (contracts/spec/
//! diorama.ts `clip` and the keys after it, command `play`).
//!
//! A clip is (first frame, frame count, frames per second, loop, next). The
//! actor starts in clip 0. A clip that does not loop holds its last frame
//! for one frame time and hands over to its `next` clip, so a swing returns
//! to the ready pose without a guest call. Frame indices are within one size
//! level of a projected actor's frame set.

use alloc::vec::Vec;

use pocketjs_core::spec::diorama as ds;

/// One clip as the creation keys set it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clip {
    pub start: u32,
    pub frames: u32,
    pub fps: f32,
    pub looped: bool,
    pub next: u32,
}

/// The clips of an actor and the one playing.
#[derive(Clone, Debug, Default)]
pub struct Clips {
    clips: Vec<Clip>,
    current: usize,
    t: f32,
}

impl Clips {
    /// The clips of a creation's `[key, value]` pairs.
    pub fn parse(pairs: impl Iterator<Item = (u32, f64)>) -> Clips {
        let mut clips: Vec<Clip> = Vec::new();
        for (k, v) in pairs {
            if k == ds::KEY_CLIP {
                clips.push(Clip { start: v.max(0.0) as u32, frames: 1, fps: 12.0, looped: false, next: 0 });
                continue;
            }
            let Some(c) = clips.last_mut() else { continue };
            match k {
                ds::KEY_CLIP_FRAMES => c.frames = (v as u32).max(1),
                ds::KEY_CLIP_FPS => c.fps = v as f32,
                ds::KEY_CLIP_LOOP => c.looped = v != 0.0,
                ds::KEY_CLIP_NEXT => c.next = v.max(0.0) as u32,
                _ => {}
            }
        }
        Clips { clips, current: 0, t: 0.0 }
    }

    pub fn is_empty(&self) -> bool {
        self.clips.is_empty()
    }

    /// The clip playing.
    pub fn current(&self) -> usize {
        self.current
    }

    /// Play `clip`; a clip already playing restarts only with `restart`.
    pub fn play(&mut self, clip: u32, restart: bool) {
        let clip = clip as usize;
        if clip >= self.clips.len() || (clip == self.current && !restart) {
            return;
        }
        self.current = clip;
        self.t = 0.0;
    }

    /// Advance by `dt` seconds; returns the frame to show.
    pub fn step(&mut self, dt: f32) -> u32 {
        if self.clips.is_empty() {
            return 0;
        }
        self.t += dt;
        // A chain of short clips may end within one step.
        for _ in 0..self.clips.len() {
            let c = self.clips[self.current];
            let index = if c.fps > 0.0 { (self.t * c.fps) as u32 } else { 0 };
            if index < c.frames {
                return c.start + index;
            }
            if c.looped {
                let period = c.frames as f32 / c.fps;
                self.t -= period * ((self.t / period) as u32) as f32;
                return c.start + ((self.t * c.fps) as u32).min(c.frames - 1);
            }
            // Hold the last frame one frame time, then hand over.
            if self.t < (c.frames + 1) as f32 / c.fps || c.next as usize >= self.clips.len() || c.next as usize == self.current {
                return c.start + c.frames - 1;
            }
            self.t -= (c.frames + 1) as f32 / c.fps;
            self.current = c.next as usize;
        }
        let c = self.clips[self.current];
        c.start
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clips() -> Clips {
        // 0: ready (frame 0, loops), 1: swing frames 1..6 at 24 fps, then 0.
        let keys = [
            (ds::KEY_CLIP, 0.0),
            (ds::KEY_CLIP_FRAMES, 1.0),
            (ds::KEY_CLIP_LOOP, 1.0),
            (ds::KEY_CLIP, 1.0),
            (ds::KEY_CLIP_FRAMES, 6.0),
            (ds::KEY_CLIP_FPS, 24.0),
            (ds::KEY_CLIP_NEXT, 0.0),
        ];
        Clips::parse(keys.into_iter())
    }

    #[test]
    fn a_swing_plays_its_frames_holds_the_last_and_returns_to_ready() {
        let mut c = clips();
        let dt = 1.0 / 60.0;
        assert_eq!(c.step(dt), 0);
        c.play(1, true);
        let shown: Vec<u32> = (0..24).map(|_| c.step(dt)).collect();
        // 24 fps at 60 Hz: 2.5 ticks per frame; frame 6 holds for one more
        // frame time, then the ready frame.
        assert_eq!(&shown[..3], &[1, 1, 2]);
        assert!(shown.contains(&6));
        assert_eq!(*shown.last().unwrap(), 0, "{shown:?}");
        assert_eq!(c.current(), 0);
    }

    #[test]
    fn play_without_restart_keeps_a_running_clip() {
        let mut c = clips();
        c.play(1, true);
        for _ in 0..5 {
            c.step(1.0 / 60.0);
        }
        let before = c.step(0.0);
        c.play(1, false);
        assert_eq!(c.step(0.0), before);
        c.play(1, true);
        assert_eq!(c.step(0.0), 1);
        c.play(7, true);
        assert_eq!(c.current(), 1, "an unknown clip is ignored");
    }
}
