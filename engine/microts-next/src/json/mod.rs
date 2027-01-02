//! `json.*`: the text level of `JSON.parse` and `JSON.stringify`.
//!
//! [`Scan`] reads a text once, from its start to its end, and checks it while it reads. A
//! generated decoder and the builder of a tree call the same methods, so both accept the same
//! texts, see the same values and end with the same error. [`Writer`] takes the parts of a value
//! in order and lays them out as `JSON.stringify` does.
//!
//! # Strings
//!
//! The text of a program is UTF-8 and holds no lone half of a surrogate pair
//! ([`text`](crate::text)). **An escape that writes a lone half is U+FFFD**, in a value and in a
//! key, so two keys that differ in lone halves only are one key. Two escapes that write a pair
//! are one character. [`Writer`] prints U+FFFD as that character; `JSON.stringify` prints a lone
//! half as `\udxxx`, which no text of a program makes it do here.
//!
//! # Nesting
//!
//! The caller of [`Scan::new`] states how many arrays and objects may be open at once. Methods
//! that pass over a value recurse once per level, so the limit bounds the stack of every user of
//! the scanner. JavaScript has no such limit.

mod scan;
mod string;
mod write;

pub use scan::{Kind, Scan, Whole};
pub use string::Text;
pub use write::{Writer, indent_count, indent_text, quote, quote_into};

/// Why a text has no value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// The text is not JSON; `JSON.parse` throws a `SyntaxError`.
    Syntax,
    /// More arrays and objects are open at once than the caller allows: a `RangeError`.
    Depth,
}
