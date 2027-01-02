//! Texts with a capacity.

use core::fmt;

use super::lent::Str;
use super::number::Digits;
use super::parts::{FormatParts, Part, Sink, TextBuf};
use super::read::{is_high, is_low};
use crate::seq::capacity_exceeded;

/// `Cap<string, N>`: up to `N` units in place, in 2N + 2 bytes.
#[derive(Clone, Copy)]
pub struct Cap<const N: usize> {
    len: u16,
    units: [u16; N],
}

impl<const N: usize> Cap<N> {
    /// A text without units.
    pub const fn new() -> Self {
        const { assert!(N <= u16::MAX as usize, "a capacity has 16 bits") };
        Cap {
            len: 0,
            units: [0; N],
        }
    }

    /// The text as an operand.
    #[inline]
    pub fn lend(&self) -> Str<'_> {
        Str::wide(self.units.get(..usize::from(self.len)).unwrap_or(&[]))
    }

    /// Appends the units that fit, and says whether all did. A cut between the halves of a pair
    /// leaves out both.
    fn push(&mut self, units: impl Iterator<Item = u16>) -> bool {
        for unit in units {
            let at = usize::from(self.len);
            if let Some(slot) = self.units.get_mut(at) {
                *slot = unit;
                self.len += 1;
                continue;
            }
            let split = is_low(unit) && self.units.last().is_some_and(|last| is_high(*last));
            self.len -= u16::from(split);
            return false;
        }
        true
    }
}

/// The parts after the first unit that does not fit are dropped, also those that would fit.
struct CapSink<'a, const N: usize> {
    cap: &'a mut Cap<N>,
    fits: bool,
}
impl<const N: usize> Sink for CapSink<'_, N> {
    fn text(&mut self, text: Str) {
        if self.fits {
            self.fits = self.cap.push(text.units());
        }
    }
    fn digits<const D: usize>(&mut self, digits: &Digits<D>) {
        if self.fits {
            let units = digits.bytes().iter().map(|digit| u16::from(*digit));
            self.fits = self.cap.push(units);
        }
    }
}

/// The value of a `Cap<string, N>` place after the assignment of `text`. A longer text goes to
/// [`capacity_exceeded`]; if that returns, the result is the longest prefix that fits and does
/// not end inside a surrogate pair.
pub fn cap_from<const N: usize>(text: Str) -> Cap<N> {
    let mut out = Cap::new();
    cap_push(&mut out, text);
    out
}

/// Appends to a `Cap<string, N>` place under the rule of [`cap_from`].
pub fn cap_push<const N: usize>(out: &mut Cap<N>, text: Str) {
    if !out.push(text.units()) {
        capacity_exceeded(N);
    }
}

impl<const N: usize> TextBuf for Cap<N> {
    fn append_parts<P: FormatParts>(&mut self, parts: P) {
        let mut out = CapSink {
            cap: self,
            fits: true,
        };
        parts.ready().write(&mut out);
        if !out.fits {
            capacity_exceeded(N);
        }
    }
}

impl<const N: usize> Default for Cap<N> {
    fn default() -> Self {
        Self::new()
    }
}
impl<const N: usize> PartialEq for Cap<N> {
    fn eq(&self, other: &Self) -> bool {
        self.lend() == other.lend()
    }
}
impl<const N: usize> Eq for Cap<N> {}
impl<const N: usize> fmt::Debug for Cap<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.lend().fmt(f)
    }
}
