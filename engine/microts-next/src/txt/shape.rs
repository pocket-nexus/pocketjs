//! White space, padding and repetition.

use super::lent::{Str, View};
use super::owned::Text;
use super::parts::Size;
use super::read::Position;
use crate::trap::throw;

/// The units of JavaScript's `WhiteSpace` and `LineTerminator`. `char::is_whitespace` differs: it
/// has U+0085 and lacks U+FEFF.
fn is_space(unit: u16) -> bool {
    matches!(
        unit,
        0x09..=0x0d
            | 0x20
            | 0xa0
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028
            | 0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff
    )
}

/// The white space of ASCII.
fn is_ascii_space(byte: &u8) -> bool {
    matches!(byte, 0x09..=0x0d | 0x20)
}

/// `text.trimStart()`.
#[inline(never)]
pub fn trim_start(text: Str<'_>) -> Str<'_> {
    let other = match text.0 {
        View::Ascii(ascii) => ascii.as_bytes().iter().position(|b| !is_ascii_space(b)),
        View::Wide(units) => units.iter().position(|unit| !is_space(*unit)),
    };
    text.rest(other.unwrap_or(text.len()))
}

/// `text.trimEnd()`.
#[inline(never)]
pub fn trim_end(text: Str<'_>) -> Str<'_> {
    let other = match text.0 {
        View::Ascii(ascii) => ascii.as_bytes().iter().rposition(|b| !is_ascii_space(b)),
        View::Wide(units) => units.iter().rposition(|unit| !is_space(*unit)),
    };
    text.part(0, other.map_or(0, |at| at + 1))
}

/// `text.trim()`.
pub fn trim(text: Str<'_>) -> Str<'_> {
    trim_end(trim_start(text))
}

/// The text between `start` and the rest of the missing units on the side that is padded.
#[inline(never)]
fn pad(text: Str, length: usize, filler: Str, at_start: bool) -> Text {
    let missing = length.saturating_sub(text.len());
    if missing == 0 || filler.is_empty() {
        return text.to_text();
    }
    let mut out = Text::with_room(Size {
        units: text.len() + missing,
        wide: text.size().wide || filler.size().wide,
    });
    if !at_start {
        out.push(text);
    }
    let mut left = missing;
    while left > 0 {
        let part = filler.part(0, left);
        out.push(part);
        left -= part.len();
    }
    if at_start {
        out.push(text);
    }
    out
}

/// `text.padStart(length, filler)`. A result larger than the memory stops the program.
pub fn pad_start<P: Position>(text: Str, length: P, filler: Str) -> Text {
    pad(text, length.length(), filler, true)
}

/// `text.padEnd(length, filler)`, by the rule of [`pad_start`].
pub fn pad_end<P: Position>(text: Str, length: P, filler: Str) -> Text {
    pad(text, length.length(), filler, false)
}

/// `text.repeat(count)`. A result larger than the memory stops the program, as a `RangeError`
/// does in JavaScript.
///
/// # Panics
///
/// For a negative or infinite count, in every build: JavaScript throws a `RangeError`, for the
/// empty text too.
#[inline]
pub fn repeat<P: Position>(text: Str, count: P) -> Text {
    repeated(text, count.times())
}

#[inline(never)]
fn repeated(text: Str, count: Option<usize>) -> Text {
    let Some(count) = count else {
        throw("repeat() count must not be negative or infinite");
    };
    let mut out = Text::with_room(Size {
        units: text.len().saturating_mul(count),
        wide: text.size().wide,
    });
    if !text.is_empty() {
        for _ in 0..count {
            out.push(text);
        }
    }
    out
}
