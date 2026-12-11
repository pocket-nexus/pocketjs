//! Lamps: an actor whose opacity is a light level (`DIORAMA_KEY.lamp`). The
//! actor's image is the lit picture of a part baked over the unlit one in the
//! plate, so the level crossfades between the two bakes.
//!
//! The level is the larger of the STEADY level (`glow`, set by the `light`
//! command, square-wave blinking at `blink` per second when that is above 0)
//! and a FLASH: a `flash` command or a feedback rule's `flash` output sets it
//! to a level that falls to 0 over `decay` seconds on (1 − t / decay)².
//!
//! The flash is rounded up to quarters (FLASH_STEPS), so a fade changes the
//! layer's opacity four times instead of every tick: each change repaints
//! the lamp's box, and a steady or blinking lamp repaints only when it
//! toggles.

/// Levels a fading flash passes through.
pub const FLASH_STEPS: f32 = 4.0;

/// One lamp's state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lamp {
    pub glow: f32,
    pub decay: f32,
    pub blink: f32,
    flash: f32,
    flash_t: f32,
    clock: f32,
}

impl Default for Lamp {
    fn default() -> Self {
        Lamp { glow: 0.0, decay: 0.3, blink: 0.0, flash: 0.0, flash_t: 0.0, clock: 0.0 }
    }
}

impl Lamp {
    /// Set the steady level and blink rate; a new blink starts lit.
    pub fn light(&mut self, level: f32, blink: f32) {
        if blink != self.blink {
            self.clock = 0.0;
        }
        self.glow = level.clamp(0.0, 1.0);
        self.blink = blink.max(0.0);
    }

    /// Flash to `level`; a dimmer flash than the current one is ignored.
    pub fn flash(&mut self, level: f32) {
        let level = level.clamp(0.0, 1.0);
        if level >= self.flash_level() {
            self.flash = level;
            self.flash_t = 0.0;
        }
    }

    fn flash_level(&self) -> f32 {
        if self.flash <= 0.0 || self.decay <= 0.0 || self.flash_t >= self.decay {
            return 0.0;
        }
        let u = 1.0 - self.flash_t / self.decay;
        let level = self.flash * u * u;
        // Up to the next quarter: (level · steps) rounded up, over steps.
        let steps = level * FLASH_STEPS;
        let whole = steps as u32 as f32;
        (if steps > whole { whole + 1.0 } else { whole }) / FLASH_STEPS
    }

    /// Advance `dt` seconds and return the light level, 0..1.
    pub fn step(&mut self, dt: f32) -> f32 {
        self.clock += dt;
        self.flash_t += dt;
        let steady = if self.blink > 0.0 {
            let phase = self.clock * self.blink;
            if phase - ((phase as u32) as f32) < 0.5 {
                self.glow
            } else {
                0.0
            }
        } else {
            self.glow
        };
        let flash = self.flash_level();
        if flash <= 0.0 {
            self.flash = 0.0;
        }
        steady.max(flash)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_flash_fades_to_the_steady_level() {
        let mut lamp = Lamp { decay: 0.2, ..Lamp::default() };
        lamp.light(0.25, 0.0);
        assert_eq!(lamp.step(0.01), 0.25);
        lamp.flash(1.0);
        let first = lamp.step(1.0 / 60.0);
        assert_eq!(first, 1.0, "the first quarter");
        let mut level = first;
        for _ in 0..6 {
            let next = lamp.step(1.0 / 60.0);
            assert!(next <= level);
            level = next;
        }
        for _ in 0..20 {
            level = lamp.step(1.0 / 60.0);
        }
        assert_eq!(level, 0.25, "back to steady after the decay");
    }

    #[test]
    fn a_fade_passes_through_a_few_levels() {
        let mut lamp = Lamp { decay: 0.3, ..Lamp::default() };
        lamp.flash(1.0);
        let mut levels: alloc::vec::Vec<f32> = alloc::vec::Vec::new();
        for _ in 0..30 {
            let l = lamp.step(1.0 / 60.0);
            if levels.last() != Some(&l) {
                levels.push(l);
            }
        }
        assert_eq!(levels, [1.0, 0.75, 0.5, 0.25, 0.0], "four changes over the fade");
    }

    #[test]
    fn a_blinking_lamp_is_lit_half_of_each_period() {
        let mut lamp = Lamp::default();
        lamp.light(1.0, 2.0);
        let lit = (0..120).filter(|_| lamp.step(1.0 / 120.0) > 0.5).count();
        assert!((58..=62).contains(&lit), "{lit}");
    }
}
