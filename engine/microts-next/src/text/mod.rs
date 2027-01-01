//! `text.*`: strings and formatting.
//!
//! # Indices and surrogate pairs
//!
//! An index counts UTF-16 code units, as in JavaScript, over a Rust string that stores
//! UTF-8. Finding an index walks the string from its start, so an operation with an index
//! takes time proportional to the index.
//!
//! A character outside the basic multilingual plane has two code units. JavaScript can cut
//! such a pair and hold one half; a Rust string cannot. Every function here returns
//! JavaScript's result after `String.prototype.toWellFormed`: **a lone half is U+FFFD**.
//! The length in code units is that of the JavaScript result. Joining two halves again
//! gives two U+FFFD, not the character. [`char_code_at`] and [`code_point_at`] return
//! numbers and report the half itself.
//!
//! # Absent arguments
//!
//! The parameters of every function are complete. For an omitted end or position the
//! compiler passes: [`END`] for the end of `slice` and `substring`, for the position of
//! `lastIndexOf` and for the end of `endsWith`; 0 for the position of `indexOf`,
//! `includes` and `startsWith`; a space for the filler of `padStart` and `padEnd`.

mod display;
mod number;
mod replace;
mod search;
mod shape;
mod utf16;

pub(crate) use display::join_into;
pub use display::{FormatParts, Group, JsDisplay, TextBuf, append, format};
pub use number::{from_int_radix, to_fixed};
pub use replace::{replace, replace_all};
pub use search::{compare, ends_with, eq, includes, index_of, last_index_of, split, starts_with};
pub use shape::{
    cap_from, cap_push, pad_end, pad_start, repeat, to_lower_case, to_upper_case, trim, trim_end,
    trim_start,
};
pub use utf16::{
    at, char_at, char_code_at, chars, code_point_at, code_point_count, code_points, from_char_code,
    from_code_point, length, slice, substring,
};

/// The index that stands for an omitted end: past the end of every string.
pub const END: i32 = i32::MAX;

/// The static name of a variant of a generated enum.
#[inline]
pub fn enum_name<E: crate::val::JsEnum>(value: E) -> &'static str {
    value.name()
}

/// The operations whose result is a part of the argument, without the copy. A lone half of
/// a surrogate pair is the static string U+FFFD.
pub mod borrowed {
    pub use super::shape::borrowed::{trim, trim_end, trim_start};
    pub use super::utf16::borrowed::{at, char_at};
}
