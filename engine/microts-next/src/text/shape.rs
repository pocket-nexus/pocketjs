//! Case, white space, padding, repetition, and strings with a capacity.

use alloc::string::String;

use super::utf16::{push_units, units};
use crate::index::non_negative;
use crate::seq::capacity_exceeded;

/// `text.toUpperCase()`.
///
/// Both case functions use the full, locale-independent Unicode mapping of `alloc`, with
/// multi-character results (`ß` gives `SS`) and the final sigma, in the Unicode version of
/// the Rust toolchain. The tables are linked into programs that call the function: 4 KB of
/// flash on thumbv8m for `to_upper_case`, 8 KB for `to_lower_case`.
pub fn to_upper_case(text: &str) -> String {
    text.to_uppercase()
}

/// `text.toLowerCase()`, by the mapping described at [`to_upper_case`].
pub fn to_lower_case(text: &str) -> String {
    text.to_lowercase()
}

/// JavaScript's `WhiteSpace` and `LineTerminator`. Rust's `char::is_whitespace` differs: it
/// has U+0085 and lacks U+FEFF.
fn is_space(character: char) -> bool {
    matches!(
        character,
        '\t'..='\r'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

pub mod borrowed {
    use super::is_space;

    /// [`trim`](super::trim) without the copy.
    pub fn trim(text: &str) -> &str {
        text.trim_matches(is_space)
    }

    /// [`trim_start`](super::trim_start) without the copy.
    pub fn trim_start(text: &str) -> &str {
        text.trim_start_matches(is_space)
    }

    /// [`trim_end`](super::trim_end) without the copy.
    pub fn trim_end(text: &str) -> &str {
        text.trim_end_matches(is_space)
    }
}

/// `text.trim()`.
pub fn trim(text: &str) -> String {
    borrowed::trim(text).into()
}

/// `text.trimStart()`.
pub fn trim_start(text: &str) -> String {
    borrowed::trim_start(text).into()
}

/// `text.trimEnd()`.
pub fn trim_end(text: &str) -> String {
    borrowed::trim_end(text).into()
}

/// Appends `count` code units of the repeated filler. An empty filler has the count 0.
fn push_filler(out: &mut String, count: usize, filler: &str) {
    if count == 0 {
        return;
    }
    let filler_units = units(filler);
    for _ in 0..count / filler_units {
        out.push_str(filler);
    }
    push_units(out, filler, 0, count % filler_units);
}

/// The code units missing to `length`; 0 for an empty filler.
fn missing_units(text: &str, length: i32, filler: &str) -> usize {
    if filler.is_empty() {
        0
    } else {
        non_negative(length).saturating_sub(units(text))
    }
}

/// `text.padStart(length, filler)`: `length` counts code units.
pub fn pad_start(text: &str, length: i32, filler: &str) -> String {
    let missing = missing_units(text, length, filler);
    let mut out = String::with_capacity(missing + text.len());
    push_filler(&mut out, missing, filler);
    out.push_str(text);
    out
}

/// `text.padEnd(length, filler)`: `length` counts code units.
pub fn pad_end(text: &str, length: i32, filler: &str) -> String {
    let missing = missing_units(text, length, filler);
    let mut out = String::with_capacity(missing + text.len());
    out.push_str(text);
    push_filler(&mut out, missing, filler);
    out
}

/// `text.repeat(count)`.
///
/// # Panics
///
/// For a negative count, in every build: JavaScript throws a `RangeError`.
pub fn repeat(text: &str, count: i32) -> String {
    match usize::try_from(count) {
        Ok(count) => text.repeat(count),
        Err(_) => crate::trap::throw("repeat() count must not be negative"),
    }
}

/// The value of a `Cap<string, N>` place after the assignment of `text`. The capacity
/// counts bytes of UTF-8. A longer text goes to [`capacity_exceeded`]; if that returns, the
/// result is the longest prefix of whole characters that fits.
pub fn cap_from<const N: usize>(text: &str) -> heapless::String<N> {
    let mut out = heapless::String::new();
    cap_push(&mut out, text);
    out
}

/// Appends to a `Cap<string, N>` place under the rule of [`cap_from`].
pub fn cap_push<const N: usize>(out: &mut heapless::String<N>, text: &str) {
    for character in text.chars() {
        if out.push(character).is_err() {
            return capacity_exceeded(N);
        }
    }
}
