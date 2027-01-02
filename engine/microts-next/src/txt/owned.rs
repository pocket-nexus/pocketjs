//! The owned text.

use alloc::string::String;
use core::fmt;

use super::buf::Buf;
use super::lent::{Str, View};
use super::limit;
use super::parts::Size;

/// A text with its own storage, or a literal that no operation has written yet.
///
/// # Size
///
/// `Text` and `Option<Text>` take 12 bytes on a 32-bit target. This rests on two facts of the
/// compiler and the standard library, and neither is a guarantee of the language:
///
/// - The capacity of a `String` is never above `isize::MAX`, and its type says so to the compiler.
///   The values above it are free, and the other variants and the `None` of an option are some of
///   them.
/// - The compiler places the 8 bytes of every other variant beside that field.
///
/// Without either, the discriminant takes a word of its own and both types have 16 bytes. An
/// assertion below stops the build there, because nothing else would show it.
pub struct Text(pub(super) Repr);

pub(super) enum Repr {
    /// Bytes below 0x80 and no other.
    Ascii(String),
    Wide(Buf),
    /// Up to three units.
    Few(u8, [u16; 3]),
    /// A literal: bytes below 0x80 and no other.
    Lit(&'static str),
    WideLit(&'static [u16]),
}

#[cfg(target_pointer_width = "32")]
const _: () = assert!(
    size_of::<Text>() == 12 && size_of::<Option<Text>>() == 12 && size_of::<Str<'static>>() == 12,
    "a text takes three words"
);

impl Text {
    /// The text without units.
    pub const EMPTY: Self = Text(Repr::Lit(""));

    /// A literal whose units are all ASCII, by the rule of [`Str::lit`]. It allocates at the
    /// first write to it.
    pub const fn lit(text: &'static str) -> Self {
        assert!(text.is_ascii(), "a literal with other units takes `wide`");
        limit(text.len());
        Text(Repr::Lit(text))
    }

    /// A literal of these units.
    pub const fn wide(units: &'static [u16]) -> Self {
        limit(units.len());
        Text(Repr::WideLit(units))
    }

    /// The text as an operand.
    #[inline]
    pub fn lend(&self) -> Str<'_> {
        Str(match &self.0 {
            Repr::Ascii(ascii) => View::Ascii(ascii),
            Repr::Wide(buf) => View::Wide(buf.units()),
            Repr::Few(len, units) => View::Wide(units.get(..usize::from(*len)).unwrap_or(&[])),
            Repr::Lit(ascii) => View::Ascii(ascii),
            Repr::WideLit(units) => View::Wide(units),
        })
    }

    /// A text in the storage of a `String` whose bytes are all below 0x80.
    #[inline]
    pub(super) fn narrow(ascii: String) -> Self {
        limit(ascii.len());
        Text(Repr::Ascii(ascii))
    }

    /// An empty text that has room for parts of this size.
    #[inline(never)]
    pub(super) fn with_room(size: Size) -> Self {
        limit(size.units);
        Text(match size {
            Size { units: 0, .. } => Repr::Lit(""),
            Size {
                units: ..=3,
                wide: true,
            } => Repr::Few(0, [0; 3]),
            Size { units, wide: true } => Repr::Wide(Buf::with_room(units)),
            Size { units, wide: false } => Repr::Ascii(String::with_capacity(units)),
        })
    }

    /// Prepares the text for an append of parts of this size: storage of its own with the room,
    /// and wide storage for a wide part. The room at least doubles when it grows.
    #[inline(never)]
    pub(super) fn reserve(&mut self, more: Size) {
        let wide = match &mut self.0 {
            _ if more.units == 0 => return,
            Repr::Ascii(ascii) if !more.wide => {
                limit(ascii.len().saturating_add(more.units));
                return ascii.reserve(more.units);
            }
            Repr::Wide(buf) => return buf.reserve(more.units),
            Repr::Few(len, _) if more.units <= 3 - usize::from(*len) => return,
            Repr::Ascii(_) | Repr::Lit(_) => more.wide,
            Repr::Few(..) | Repr::WideLit(_) => true,
        };
        let text = self.lend();
        let mut out = Text::with_room(Size {
            units: text.len().saturating_add(more.units),
            wide,
        });
        out.push(text);
        *self = out;
    }

    /// The places of the next `more` units of a wide text, which count as written. The room was
    /// reserved; a narrow text has no such places.
    fn claim(&mut self, more: usize) -> &mut [u16] {
        match &mut self.0 {
            Repr::Wide(buf) => buf.claim(more),
            Repr::Few(len, units) => {
                let from = usize::from(*len);
                *len += more as u8;
                units.get_mut(from..from + more).unwrap_or(&mut [])
            }
            _ => &mut [],
        }
    }

    /// `text += part`.
    #[inline(never)]
    pub fn push(&mut self, part: Str) {
        match (&mut self.0, part.0) {
            (Repr::Ascii(out), View::Ascii(ascii)) => {
                limit(out.len() + ascii.len());
                out.push_str(ascii);
            }
            _ => self.push_any(part),
        }
    }

    /// The append where a side is wide or the text is a literal.
    #[inline(never)]
    fn push_any(&mut self, part: Str) {
        self.reserve(part.size());
        match (&mut self.0, part.0) {
            (Repr::Ascii(out), View::Ascii(ascii)) => out.push_str(ascii),
            (_, View::Ascii(ascii)) => widen(self.claim(ascii.len()), ascii.as_bytes()),
            (_, View::Wide(units)) => {
                let slots = self.claim(units.len());
                // A literal is left for an empty part only.
                if slots.len() == units.len() {
                    slots.copy_from_slice(units);
                }
            }
        }
    }

    /// Appends bytes below 0x80 that are not known to be a `str`.
    #[inline(never)]
    pub(super) fn push_digits(&mut self, digits: &[u8]) {
        self.reserve(Size {
            units: digits.len(),
            wide: false,
        });
        match &mut self.0 {
            Repr::Ascii(out) => push_bytes(out, digits),
            _ => widen(self.claim(digits.len()), digits),
        }
    }

    /// The copy that [`Str::to_text`] gives.
    #[inline(never)]
    pub(super) fn copied(text: Str) -> Self {
        let units = match text.0 {
            View::Ascii(ascii) if ascii.len() > 1 => return Text::narrow(String::from(ascii)),
            View::Ascii(ascii) => {
                return ascii
                    .bytes()
                    .next()
                    .map_or(Self::EMPTY, |byte| Self::ascii_unit(byte.into()));
            }
            View::Wide(units) => units,
        };
        let wide = units.iter().any(|unit| *unit >= 0x80);
        match (wide, units) {
            (false, []) => Self::EMPTY,
            (false, [unit]) => Self::ascii_unit(*unit),
            (false, _) => {
                let mut out = String::with_capacity(units.len());
                for unit in units {
                    out.push(char::from(*unit as u8 & 0x7f));
                }
                Text::narrow(out)
            }
            (true, [a]) => Self::few(1, [*a, 0, 0]),
            (true, [a, b]) => Self::few(2, [*a, *b, 0]),
            (true, [a, b, c]) => Self::few(3, [*a, *b, *c]),
            (true, _) => Text(Repr::Wide(Buf::of(units))),
        }
    }

    /// The text of a unit below 0x80.
    pub(super) fn ascii_unit(unit: u16) -> Self {
        match Str::ascii_unit(unit).0 {
            View::Ascii(ascii) => Text(Repr::Lit(ascii)),
            View::Wide(_) => Text::EMPTY,
        }
    }

    /// A text of up to three units.
    pub(super) const fn few(len: u8, units: [u16; 3]) -> Self {
        Text(Repr::Few(len, units))
    }

    /// A text the host gives. One in ASCII keeps its storage; another is converted, with one
    /// allocation for more than three units.
    #[inline(never)]
    pub fn from_utf8(text: String) -> Self {
        if text.is_ascii() {
            Text::narrow(text)
        } else {
            Self::converted(&text)
        }
    }

    /// The units of a UTF-8 text that is not in ASCII.
    #[inline(never)]
    pub(super) fn converted(text: &str) -> Self {
        let units = utf16_len(text);
        let mut out = Text::with_room(Size { units, wide: true });
        for (slot, unit) in out.claim(units).iter_mut().zip(text.encode_utf16()) {
            *slot = unit;
        }
        out
    }
}

/// Appends bytes below 0x80. The mask tells the compiler so, and each takes one byte of UTF-8.
#[inline]
pub(super) fn push_bytes(out: &mut String, bytes: &[u8]) {
    for byte in bytes {
        out.push(char::from(byte & 0x7f));
    }
}

/// Writes bytes below 0x80 as units.
fn widen(slots: &mut [u16], bytes: &[u8]) {
    for (slot, byte) in slots.iter_mut().zip(bytes) {
        *slot = u16::from(*byte);
    }
}

/// The units of a UTF-8 text: one for each character, and two for one of four bytes.
pub(super) fn utf16_len(text: &str) -> usize {
    text.bytes()
        .map(|byte| usize::from(byte as i8 >= -0x40) + usize::from(byte >= 0xf0))
        .sum()
}

/// A text from UTF-8, by the rule of [`Text::from_utf8`] with a copy.
impl From<&str> for Text {
    fn from(text: &str) -> Self {
        if text.is_ascii() {
            Str(View::Ascii(text)).to_text()
        } else {
            Self::converted(text)
        }
    }
}

impl From<Str<'_>> for Text {
    fn from(text: Str) -> Self {
        text.to_text()
    }
}

/// A copy has room for its units and no more. A literal stays one.
impl Clone for Text {
    fn clone(&self) -> Self {
        match &self.0 {
            Repr::Lit(ascii) => Text(Repr::Lit(ascii)),
            Repr::WideLit(units) => Text(Repr::WideLit(units)),
            _ => self.lend().to_text(),
        }
    }
}

impl Default for Text {
    fn default() -> Self {
        Text::EMPTY
    }
}

impl fmt::Debug for Text {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.lend().fmt(f)
    }
}
