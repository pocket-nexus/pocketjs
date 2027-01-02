//! The lent text.

use core::fmt;

use super::limit;
use super::owned::Text;
use super::parts::Size;

/// A part of a text, or a literal: 12 bytes on a 32-bit target, and a copy of it is a copy of
/// these bytes.
#[derive(Clone, Copy)]
pub struct Str<'a>(pub(super) View<'a>);

#[derive(Clone, Copy)]
pub(super) enum View<'a> {
    /// Bytes below 0x80 and no other.
    Ascii(&'a str),
    Wide(&'a [u16]),
}

/// The one-unit texts of ASCII, one after another.
static ASCII: &str = {
    const BYTES: [u8; 128] = {
        let mut bytes = [0; 128];
        let mut at = 0;
        while at < bytes.len() {
            bytes[at] = at as u8;
            at += 1;
        }
        bytes
    };
    match core::str::from_utf8(&BYTES) {
        Ok(text) => text,
        Err(_) => panic!("bytes below 0x80 are UTF-8"),
    }
};

impl<'a> Str<'a> {
    /// The text without units.
    pub const EMPTY: Self = Str(View::Ascii(""));

    /// A literal whose units are all ASCII. Generated code calls it in a constant, where another
    /// literal is a compile error; [`wide`](Str::wide) takes the units of one.
    ///
    /// ```
    /// use microts::txt::Str;
    /// const YES: Str = Str::lit("yes");
    /// assert_eq!(YES.len(), 3);
    /// ```
    /// ```compile_fail,E0080
    /// use microts::txt::Str;
    /// const CAFE: Str = Str::lit("caf\u{e9}");
    /// ```
    ///
    /// # Panics
    ///
    /// For a byte above 0x7F.
    pub const fn lit(text: &'a str) -> Self {
        assert!(text.is_ascii(), "a literal with other units takes `wide`");
        limit(text.len());
        Str(View::Ascii(text))
    }

    /// A text of these units: a literal with a unit above 0x7F, or one with half of a pair.
    pub const fn wide(units: &'a [u16]) -> Self {
        limit(units.len());
        Str(View::Wide(units))
    }

    /// The ASCII text of a unit below 0x80, and the empty text for another.
    pub(super) fn ascii_unit(unit: u16) -> Str<'static> {
        let at = usize::from(unit);
        Str(View::Ascii(ASCII.get(at..=at).unwrap_or("")))
    }

    /// The number of units.
    #[inline]
    pub const fn len(self) -> usize {
        match self.0 {
            View::Ascii(ascii) => ascii.len(),
            View::Wide(units) => units.len(),
        }
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.len() == 0
    }

    /// The unit at an index.
    #[inline]
    pub fn get(self, at: usize) -> Option<u16> {
        match self.0 {
            View::Ascii(ascii) => ascii.as_bytes().get(at).map(|byte| u16::from(*byte)),
            View::Wide(units) => units.get(at).copied(),
        }
    }

    /// The units `from..to`; both bounds are limited to the text.
    #[inline(never)]
    pub fn part(self, from: usize, to: usize) -> Str<'a> {
        let to = to.min(self.len());
        let from = from.min(to);
        Str(match self.0 {
            View::Ascii(ascii) => View::Ascii(ascii.get(from..to).unwrap_or("")),
            View::Wide(units) => View::Wide(units.get(from..to).unwrap_or(&[])),
        })
    }

    /// The units from an index to the end.
    #[inline]
    pub(super) fn rest(self, from: usize) -> Str<'a> {
        self.part(from, usize::MAX)
    }

    /// The units in order.
    #[inline]
    pub fn units(self) -> Units<'a> {
        Units(self)
    }

    /// The text as an owned one: one allocation, and none for one unit, for no unit and for up
    /// to three units of which one is not ASCII. The copy is narrow when every unit is ASCII.
    pub fn to_text(self) -> Text {
        Text::copied(self)
    }

    #[inline]
    pub(super) const fn size(self) -> Size {
        Size {
            units: self.len(),
            wide: matches!(self.0, View::Wide(_)),
        }
    }
}

/// The units of a text: see [`Str::units`].
#[derive(Clone)]
pub struct Units<'a>(Str<'a>);

impl Iterator for Units<'_> {
    type Item = u16;

    #[inline]
    fn next(&mut self) -> Option<u16> {
        match &mut self.0.0 {
            View::Ascii(ascii) => {
                let (unit, rest) = ascii.split_at_checked(1)?;
                *ascii = rest;
                unit.as_bytes().first().map(|byte| u16::from(*byte))
            }
            View::Wide(units) => {
                let (unit, rest) = units.split_first()?;
                *units = rest;
                Some(*unit)
            }
        }
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        (self.0.len(), Some(self.0.len()))
    }
}
impl ExactSizeIterator for Units<'_> {}

/// The text in quotes with the escapes of Rust; half of a pair is `\u{d83d}`.
impl fmt::Debug for Str<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("\"")?;
        for character in char::decode_utf16(self.units()) {
            match character {
                Ok(character) => write!(f, "{}", character.escape_debug())?,
                Err(half) => write!(f, "\\u{{{:x}}}", half.unpaired_surrogate())?,
            }
        }
        f.write_str("\"")
    }
}
