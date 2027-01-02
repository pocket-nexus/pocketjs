//! Units, characters and parts.

use alloc::vec::Vec;

use super::END;
use super::lent::{Str, View};
use super::owned::Text;
use crate::index::{from_end, non_negative};

/// An index that a program computed: an `i32`, or a `number` with any value.
pub trait Position: Copy {
    /// The index by ToIntegerOrInfinity, limited to the `i32` values: the argument of `at`,
    /// `charAt`, `charCodeAt` and `codePointAt`.
    fn truncated(self) -> i32;

    /// The index when the value is a whole number that is not negative. `s[i]` names a property,
    /// and no text has a property `1.5`, `-1` or `NaN`.
    fn whole(self) -> Option<usize>;

    /// The position of `lastIndexOf`: as [`truncated`](Position::truncated), but NaN is the end.
    fn last(self) -> i32;

    /// The length of `padStart` and `padEnd` by ToLength: a negative one and NaN are 0. One that no
    /// text can have stays larger than every length.
    fn length(self) -> usize;

    /// The count of `repeat` by ToIntegerOrInfinity, and `None` for one that JavaScript rejects:
    /// negative or infinite.
    fn times(self) -> Option<usize>;
}
impl Position for i32 {
    #[inline]
    fn truncated(self) -> i32 {
        self
    }
    #[inline]
    fn whole(self) -> Option<usize> {
        usize::try_from(self).ok()
    }
    #[inline]
    fn last(self) -> i32 {
        self
    }
    #[inline]
    fn length(self) -> usize {
        non_negative(self)
    }
    #[inline]
    fn times(self) -> Option<usize> {
        self.whole()
    }
}
macro_rules! float {
    ($($ty:ty)*) => { $(
        impl Position for $ty {
            #[inline]
            fn truncated(self) -> i32 {
                self as i32
            }
            #[inline]
            fn whole(self) -> Option<usize> {
                let index = self as i32;
                if index as $ty == self { index.whole() } else { None }
            }
            #[inline]
            fn last(self) -> i32 {
                if self.is_nan() { END } else { self as i32 }
            }
            #[inline]
            fn length(self) -> usize {
                self as usize
            }
            #[inline]
            fn times(self) -> Option<usize> {
                let rejected = self <= -1.0 || self == <$ty>::INFINITY;
                if rejected { None } else { Some(self as usize) }
            }
        }
    )* };
}
float!(f32 f64);

/// `text.length`.
#[inline]
pub fn length(text: Str) -> i32 {
    text.len() as i32
}

/// The unit at an index, and -1 outside the text: the form of a one-unit text that is compared
/// with constants and appended. It is the form of `s[index]`: the empty text that `charAt` gives
/// outside the text is another value of this form, -2, which this function does not give.
#[inline]
pub fn unit(text: Str, index: i32) -> i32 {
    // A negative index is above every length as a `usize`.
    text.get(index as usize).map_or(-1, i32::from)
}

/// The text of the unit at an index, and `None` outside the text.
fn one(text: Str<'_>, at: usize) -> Option<Str<'_>> {
    (at < text.len()).then(|| text.part(at, at + 1))
}

/// `text[index]`: one unit, and `None` for an index that is negative, a fraction or not inside
/// the text.
#[inline]
pub fn index<P: Position>(text: Str<'_>, index: P) -> Option<Str<'_>> {
    one(text, index.whole()?)
}

/// `text.at(index)`: one unit; a negative index counts from the end.
pub fn at<P: Position>(text: Str<'_>, index: P) -> Option<Str<'_>> {
    let index = index.truncated();
    let at = if index < 0 {
        text.len().checked_sub(index.unsigned_abs() as usize)?
    } else {
        index as usize
    };
    one(text, at)
}

/// `text.charAt(index)`: one unit, and the empty text outside the text.
pub fn char_at<P: Position>(text: Str<'_>, index: P) -> Str<'_> {
    let found = index.truncated().whole().and_then(|at| one(text, at));
    found.unwrap_or(Str::EMPTY)
}

/// `text.charCodeAt(index)`, and `None` where JavaScript gives NaN.
#[inline]
pub fn char_code_at<P: Position>(text: Str, index: P) -> Option<i32> {
    text.get(index.truncated() as usize).map(i32::from)
}

/// The first half of a surrogate pair.
#[inline]
pub(super) fn is_high(unit: u16) -> bool {
    unit & 0xfc00 == 0xd800
}
/// The second half of a surrogate pair.
#[inline]
pub(super) fn is_low(unit: u16) -> bool {
    unit & 0xfc00 == 0xdc00
}

/// The character of two halves.
#[inline]
pub(super) fn pair(high: u16, low: u16) -> u32 {
    0x10000 + (u32::from(high & 0x3ff) << 10 | u32::from(low & 0x3ff))
}

/// The code point at the start of a text, and the units after it. Half of a pair without the
/// other one is a code point of one unit.
#[inline]
pub(super) fn code_point(units: &[u16]) -> Option<(u32, &[u16])> {
    match units {
        [high, low, rest @ ..] if is_high(*high) && is_low(*low) => Some((pair(*high, *low), rest)),
        [unit, rest @ ..] => Some((u32::from(*unit), rest)),
        [] => None,
    }
}

/// `text.codePointAt(index)`: the code point that starts at the index, the half itself when the
/// index is inside a pair or the half is alone, and `None` outside the text.
pub fn code_point_at<P: Position>(text: Str, index: P) -> Option<i32> {
    let at = index.truncated().whole()?;
    match text.0 {
        View::Ascii(ascii) => ascii.as_bytes().get(at).map(|byte| i32::from(*byte)),
        View::Wide(units) => Some(code_point(units.get(at..)?)?.0 as i32),
    }
}

/// The characters of a text: see [`chars`].
#[derive(Clone)]
pub struct Chars<'a>(Str<'a>);

impl<'a> Iterator for Chars<'a> {
    type Item = Str<'a>;

    #[inline]
    fn next(&mut self) -> Option<Str<'a>> {
        Some(Str(match &mut self.0.0 {
            View::Ascii(ascii) => {
                let (character, rest) = ascii.split_at_checked(1)?;
                *ascii = rest;
                View::Ascii(character)
            }
            View::Wide(units) => {
                let (_, rest) = code_point(units)?;
                let (character, rest) = units.split_at_checked(units.len() - rest.len())?;
                *units = rest;
                View::Wide(character)
            }
        }))
    }
}

/// `for (const c of text)`: the code points as parts of the text, of one or two units.
#[inline]
pub fn chars(text: Str<'_>) -> Chars<'_> {
    Chars(text)
}

/// `[...text]`: one text for each code point. A character of the program's text takes no storage
/// beside the array.
#[inline(never)]
pub fn chars_kept(text: Str) -> Vec<Text> {
    let mut out = Vec::with_capacity(code_point_count(text) as usize);
    out.extend(chars(text).map(Str::to_text));
    out
}

/// std `len(text)`: the number of code points.
pub fn code_point_count(text: Str) -> i32 {
    match text.0 {
        View::Ascii(ascii) => ascii.len() as i32,
        View::Wide(_) => chars(text).count() as i32,
    }
}

/// std `codePoints(text)`.
pub fn code_points(text: Str) -> Vec<i32> {
    let mut out = Vec::with_capacity(code_point_count(text) as usize);
    out.extend(chars(text).filter_map(|character| code_point_at(character, 0)));
    out
}

/// `String.fromCharCode(unit)`: the low 16 bits are the unit. It allocates nothing.
pub fn from_char_code(unit: i32) -> Text {
    match unit as u16 {
        unit @ ..0x80 => Text::ascii_unit(unit),
        unit => Text::few(1, [unit, 0, 0]),
    }
}

/// std `fromCodePoint(code)`: U+FFFD for a value that is not a code point or is a surrogate. It
/// allocates nothing.
pub fn from_code_point(code: i32) -> Text {
    let character = char::from_u32(code as u32).unwrap_or(char::REPLACEMENT_CHARACTER);
    let mut units = [0; 3];
    match character.encode_utf16(&mut units) {
        [unit] if *unit < 0x80 => Text::ascii_unit(*unit),
        [_] => Text::few(1, units),
        _ => Text::few(2, units),
    }
}

/// `text.slice(start, end)`: negative indices count from the end.
pub fn slice(text: Str<'_>, start: i32, end: i32) -> Str<'_> {
    let len = text.len();
    text.part(from_end(start, len), from_end(end, len))
}

/// `text.substring(start, end)`: a negative index is 0, and the smaller index is the start.
pub fn substring(text: Str<'_>, start: i32, end: i32) -> Str<'_> {
    let (a, b) = (non_negative(start), non_negative(end));
    text.part(a.min(b), a.max(b))
}
