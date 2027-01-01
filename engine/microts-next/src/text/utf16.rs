//! Indices in UTF-16 code units over UTF-8 text.

use alloc::{string::String, vec::Vec};

use crate::index::{from_end, non_negative};
use crate::trap::{Reason, stop};

/// Stands for one half of a surrogate pair.
pub(super) const LONE: &str = "\u{fffd}";

/// A position between two code units.
#[derive(Clone, Copy)]
pub(super) struct Cut {
    /// The start of the character after the position, or of the character it splits.
    pub byte: usize,
    /// The position is between the halves of the surrogate pair at `byte`.
    pub split: bool,
}

impl Cut {
    /// The start of the first whole character after the position. A character with a
    /// surrogate pair has four bytes of UTF-8.
    pub fn next_char(self) -> usize {
        if self.split { self.byte + 4 } else { self.byte }
    }
}

/// The position before the code unit `index`; an index past the end gives the end.
pub(super) fn cut(text: &str, index: usize) -> Cut {
    let mut left = index;
    for (byte, character) in text.char_indices() {
        let units = character.len_utf16();
        if left < units {
            return Cut {
                byte,
                split: left > 0,
            };
        }
        left -= units;
    }
    Cut {
        byte: text.len(),
        split: false,
    }
}

/// The number of code units.
pub(super) fn units(text: &str) -> usize {
    // One unit per character, two per character with a four-byte encoding.
    text.bytes()
        .map(|byte| usize::from(byte as i8 >= -0x40) + usize::from(byte >= 0xf0))
        .sum()
}

/// Appends the code units `from..to`; `from <= to`.
pub(super) fn push_units(out: &mut String, text: &str, from: usize, to: usize) {
    if from == to {
        return;
    }
    let start = cut(text, from);
    let rest = &text[start.byte..];
    let end = cut(rest, to - from + usize::from(start.split));
    let middle = if start.split {
        rest.get(4..end.byte).unwrap_or("")
    } else {
        &rest[..end.byte]
    };
    out.reserve(middle.len() + LONE.len() * (usize::from(start.split) + usize::from(end.split)));
    if start.split {
        out.push_str(LONE);
    }
    out.push_str(middle);
    if end.split {
        out.push_str(LONE);
    }
}

fn units_between(text: &str, from: usize, to: usize) -> String {
    let mut out = String::new();
    push_units(&mut out, text, from, to);
    out
}

/// `text.length`: the number of UTF-16 code units.
pub fn length(text: &str) -> i32 {
    units(text) as i32
}

/// std `len(text)`: the number of code points.
pub fn code_point_count(text: &str) -> i32 {
    text.chars().count() as i32
}

/// std `codePoints(text)`.
pub fn code_points(text: &str) -> Vec<i32> {
    let mut out = Vec::with_capacity(text.chars().count());
    out.extend(text.chars().map(|character| character as i32));
    out
}

/// `[...text]`: one string per code point.
pub fn chars(text: &str) -> Vec<String> {
    let mut out = Vec::with_capacity(text.chars().count());
    out.extend(text.chars().map(String::from));
    out
}

/// std `fromCodePoint(code)`: U+FFFD for a value that is not a code point or is a surrogate.
pub fn from_code_point(code: i32) -> String {
    String::from(char::from_u32(code as u32).unwrap_or(char::REPLACEMENT_CHARACTER))
}

/// `String.fromCharCode(unit)`: the low 16 bits are the code unit; a surrogate gives U+FFFD.
pub fn from_char_code(unit: i32) -> String {
    from_code_point(unit & 0xffff)
}

/// The code unit at an index and the whole character when the unit is its first.
fn unit_at(text: &str, index: i32) -> Option<(u16, char, bool)> {
    let position = cut(text, usize::try_from(index).ok()?);
    let character = text[position.byte..].chars().next()?;
    let mut buffer = [0; 2];
    character.encode_utf16(&mut buffer);
    Some((
        buffer[usize::from(position.split)],
        character,
        position.split,
    ))
}

/// `text.charCodeAt(index)`.
///
/// # Panics
///
/// For an index outside the string, in every build. JavaScript gives NaN there, and the
/// result type here is an integer.
pub fn char_code_at(text: &str, index: i32) -> i32 {
    match unit_at(text, index) {
        Some((unit, ..)) => i32::from(unit),
        None => stop(Reason::IndexOutOfRange, ""),
    }
}

/// `text.codePointAt(index)`: the code point that starts at the index, the low surrogate
/// when the index splits a pair, and `None` outside the string.
pub fn code_point_at(text: &str, index: i32) -> Option<i32> {
    unit_at(text, index).map(|(unit, character, split)| {
        if split {
            i32::from(unit)
        } else {
            character as i32
        }
    })
}

/// `text.charAt(index)`: one code unit as a string, empty outside the string.
pub fn char_at(text: &str, index: i32) -> String {
    borrowed::char_at(text, index).into()
}

/// `text.at(index)`: one code unit as a string; a negative index counts from the end.
pub fn at(text: &str, index: i32) -> Option<String> {
    borrowed::at(text, index).map(String::from)
}

/// `text.slice(start, end)`: negative indices count from the end.
pub fn slice(text: &str, start: i32, end: i32) -> String {
    // `cut` stops at the end of the text, so only a negative index needs the length.
    let (from, to) = if start < 0 || end < 0 {
        let len = units(text);
        (from_end(start, len), from_end(end, len))
    } else {
        (start as usize, end as usize)
    };
    units_between(text, from, to.max(from))
}

/// `text.substring(start, end)`: a negative index is 0, and the smaller index is the start.
pub fn substring(text: &str, start: i32, end: i32) -> String {
    let (a, b) = (non_negative(start), non_negative(end));
    units_between(text, a.min(b), a.max(b))
}

pub mod borrowed {
    use super::{LONE, cut, units};

    /// [`char_at`](super::char_at) without the copy.
    pub fn char_at(text: &str, index: i32) -> &str {
        let Ok(index) = usize::try_from(index) else {
            return "";
        };
        let position = cut(text, index);
        match text[position.byte..].chars().next() {
            None => "",
            Some(character) if character.len_utf16() == 2 => LONE,
            Some(character) => &text[position.byte..position.byte + character.len_utf8()],
        }
    }

    /// [`at`](super::at) without the copy.
    pub fn at(text: &str, index: i32) -> Option<&str> {
        let index = if index < 0 {
            units(text) as i32 + index
        } else {
            index
        };
        Some(char_at(text, index)).filter(|unit| !unit.is_empty())
    }
}
