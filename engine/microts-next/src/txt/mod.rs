//! `text.*` over texts of two widths.
//!
//! A text is a sequence of UTF-16 code units, as in JavaScript. It is stored as ASCII bytes or
//! as the units themselves, so that the length and the unit at an index take the same few
//! instructions for every text and every index.
//!
//! [`Text`] owns its units and [`Str`] lends them; an operation takes `Str` operands. One that
//! gives a part of its operand ([`slice()`], [`trim`], [`split`], …) returns a `Str` and allocates
//! nothing; [`Str::to_text`] is the copy of a part that is kept.
//!
//! # The width
//!
//! A text with a unit above 0x7F is wide. **A wide text may hold only ASCII units**: a part of a
//! wide text, or a text that was wide before an assignment. Equality, order, hash and the result
//! of every operation follow from the units, and no function tells the width to its caller.
//!
//! An append of a wide part makes a narrow text wide, in one pass. Nothing makes a wide text
//! narrow in place; a copy is narrow when all its units are ASCII.
//!
//! # Surrogate halves
//!
//! A character outside the basic multilingual plane has two units, and JavaScript can cut such a
//! pair. A half is a unit like any other here: it is stored, compared, searched and joined, and
//! two halves that meet are the character again. UTF-8 has no form for a half, so a text that
//! goes to the host holds U+FFFD in its place: see [`Utf8`].
//!
//! # Length
//!
//! A text has at most 2^31 - 1 units, as in JavaScript engines, so every length and every position
//! is an `i32`. A longer result stops the program before its storage is made, where JavaScript
//! throws a `RangeError`.
//!
//! # Arguments
//!
//! The parameters of every function are complete. For an omitted end or position the
//! compiler passes: [`END`] for the end of `slice` and `substring`, for the position of
//! `lastIndexOf` and for the end of `endsWith`; 0 for the position of `indexOf`,
//! `includes` and `startsWith`; a space for the filler of `padStart` and `padEnd`.
//!
//! A parameter that is a [`Position`] takes an `i32` or a `number`, and the function converts it by
//! the rule of its operation. The rules differ: `s[i]` reads nothing at a fraction, NaN is the end
//! of the text for `lastIndexOf`, and an infinite count of `repeat` throws.
//!
//! The other positions are `i32`, and the caller converts a `number` with `as i32`: the bounds of
//! [`slice()`] and [`substring`], and the position of [`index_of`], [`includes`], [`starts_with`] and
//! [`ends_with`]. That is JavaScript's ToIntegerOrInfinity for every length a text can have: it
//! truncates, NaN is 0, and the infinities are beyond both ends. It is right for the digits of
//! [`to_fixed`] and the radix of [`from_int_radix`] too. It is wrong for the radix of [`parse_int`]
//! and the unit of [`from_char_code`], which JavaScript takes modulo 2^32 and 2^16.

mod buf;
mod cap;
mod case;
mod lent;
mod number;
mod order;
mod owned;
mod parse;
mod parts;
mod read;
mod replace;
mod search;
mod shape;
mod utf8;

pub use cap::{Cap, cap_from, cap_push};
pub use case::{to_lower_case, to_upper_case};
pub use lent::{Str, Units};
pub use number::{Digits, Long, Short, from_int_radix, to_fixed};
pub use owned::Text;
pub use parse::{number_from_text, parse_float, parse_int};
pub use parts::{
    Element, FormatParts, Group, JsDisplay, Part, Row, Rows, Sink, Size, TextBuf, append, format,
    join,
};
pub use read::{
    Chars, Position, at, char_at, char_code_at, chars, chars_kept, code_point_at, code_point_count,
    code_points, from_char_code, from_code_point, index, length, slice, substring, unit,
};
pub use replace::{replace, replace_all};
pub use search::{
    Split, compare, ends_with, eq, includes, index_of, last_index_of, split, split_kept,
    split_lent, starts_with,
};
pub use shape::{pad_end, pad_start, repeat, trim, trim_end, trim_start};
pub use utf8::{Utf8, line, utf8};

/// The index that stands for an omitted end: past the end of every text.
pub const END: i32 = i32::MAX;

/// Stops the program for a text of more units than an `i32` counts. Each place that makes storage
/// or takes units from outside the module calls it, so the length of every text is at most this.
/// The limit is also that of an allocation on a 32-bit target, where the test is a constant.
#[inline]
const fn limit(units: usize) {
    assert!(
        usize::BITS <= 32 || units <= i32::MAX as usize,
        "a text has more than 2147483647 units"
    );
}
