//! Counters: a row of digit layers that shows a whole number from baked digit
//! images (`DIORAMA_KIND.counter`). The frames are the digits 0..9 and an
//! optional 11th blank. A digit whose value changes steps forward through
//! the digits between, one every `flipTime` seconds, as a split-flap or reel
//! readout does (7 → 8 → 9 → 0 → 1); a digit that appears or goes blank
//! changes at once. A step swaps the layer's texture only: no scale, so the
//! layer keeps one draw operation of a fixed box. Leading zeros show the
//! blank (or nothing) unless `leading` is set.

use alloc::vec::Vec;

/// What a digit position shows.
pub const BLANK: i32 = -1;

/// The digit of each position (most significant first) for `value` on
/// `digits` positions. Values past the positions keep their low digits.
pub fn digits_of(value: u64, digits: usize, leading: bool) -> Vec<i32> {
    let mut out = alloc::vec![BLANK; digits];
    let mut v = value;
    for i in (0..digits).rev() {
        let d = (v % 10) as i32;
        let shown = leading || v > 0 || i == digits - 1;
        out[i] = if shown { d } else { BLANK };
        v /= 10;
    }
    out
}

/// One digit position's state.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Flip {
    /// The digit on the layer.
    pub shown: i32,
    /// Seconds since the last step.
    pub t: f32,
}

impl Flip {
    /// Advance by `dt` toward `want`, one digit per `time` seconds; returns
    /// the digit to show.
    pub fn step(&mut self, want: i32, time: f32, dt: f32) -> i32 {
        if want == self.shown {
            self.t = 0.0;
            return self.shown;
        }
        if want == BLANK || !(0..10).contains(&self.shown) || time <= 0.0 {
            self.shown = want;
            self.t = 0.0;
            return want;
        }
        self.t += dt;
        while self.t >= time && self.shown != want {
            self.t -= time;
            self.shown = (self.shown + 1) % 10;
        }
        self.shown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn digits_are_blank_before_the_number() {
        assert_eq!(digits_of(4070, 6, false), [BLANK, BLANK, 4, 0, 7, 0]);
        assert_eq!(digits_of(0, 4, false), [BLANK, BLANK, BLANK, 0]);
        assert_eq!(digits_of(52, 4, true), [0, 0, 5, 2]);
        assert_eq!(digits_of(123456, 3, false), [4, 5, 6]);
    }

    #[test]
    fn a_digit_steps_forward_through_the_digits_between() {
        let mut flip = Flip { shown: 7, t: 0.0 };
        assert_eq!(flip.step(1, 0.1, 0.05), 7);
        assert_eq!(flip.step(1, 0.1, 0.05), 8);
        assert_eq!(flip.step(1, 0.1, 0.25), 0, "two steps: 9, 0");
        assert_eq!(flip.step(1, 0.1, 0.1), 1);
        assert_eq!(flip.step(1, 0.1, 1.0), 1, "it stays");
        let mut fresh = Flip { shown: BLANK, t: 0.0 };
        assert_eq!(fresh.step(4, 0.1, 0.01), 4, "a digit that appears shows at once");
        assert_eq!(fresh.step(BLANK, 0.1, 0.01), BLANK);
    }
}
