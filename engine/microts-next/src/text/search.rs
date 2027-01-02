//! Comparison, search and split.

use alloc::{string::String, vec::Vec};
use core::cmp::Ordering;

use super::utf16::{LONE, cut, units};
use crate::index::non_negative;

/// `a === b` for strings.
#[inline]
pub fn eq(a: &str, b: &str) -> bool {
    a == b
}

/// Order by UTF-16 code units, the order of `<` on JavaScript strings. `as i32` gives the
/// negative, zero or positive number of `text.compare`.
pub fn compare(a: &str, b: &str) -> Ordering {
    // UTF-8 bytes order like code points. Code units order differently for one pair of
    // ranges: a surrogate (0xd800..0xe000) is below U+E000..=U+FFFF, whose UTF-8 starts with
    // 0xee or 0xef, while the character it encodes is above and starts with 0xf0..=0xf4.
    fn key(byte: u8) -> u8 {
        match byte {
            0xee | 0xef => byte + 0x10,
            0xf0.. => byte - 2,
            _ => byte,
        }
    }
    a.bytes().map(key).cmp(b.bytes().map(key))
}

/// `text.indexOf(pattern, position)`; -1 when absent.
pub fn index_of(text: &str, pattern: &str, position: i32) -> i32 {
    let position = non_negative(position);
    if pattern.is_empty() {
        return position.min(units(text)) as i32;
    }
    let start = cut(text, position);
    let rest = &text[start.next_char()..];
    // A match implies that the text goes on after the position, so the position is in range.
    rest.find(pattern).map_or(-1, |byte| {
        (position + usize::from(start.split) + units(&rest[..byte])) as i32
    })
}

/// `text.lastIndexOf(pattern, position)`: the last match that starts at or before the
/// position; -1 when absent.
pub fn last_index_of(text: &str, pattern: &str, position: i32) -> i32 {
    let position = non_negative(position);
    if pattern.is_empty() {
        return position.min(units(text)) as i32;
    }
    // A match that starts at or before the position ends within this prefix.
    let end = text.floor_char_boundary(cut(text, position).byte + pattern.len());
    text[..end]
        .rfind(pattern)
        .map_or(-1, |byte| units(&text[..byte]) as i32)
}

/// `text.includes(pattern, position)`.
pub fn includes(text: &str, pattern: &str, position: i32) -> bool {
    text[cut(text, non_negative(position)).next_char()..].contains(pattern)
}

/// `text.startsWith(pattern, position)`.
pub fn starts_with(text: &str, pattern: &str, position: i32) -> bool {
    // A pattern does not start with the second half of a pair.
    let start = cut(text, non_negative(position));
    pattern.is_empty() || (!start.split && text[start.byte..].starts_with(pattern))
}

/// `text.endsWith(pattern, end)`.
pub fn ends_with(text: &str, pattern: &str, end: i32) -> bool {
    let end = cut(text, non_negative(end));
    pattern.is_empty() || (!end.split && text[..end.byte].ends_with(pattern))
}

/// `text.split(separator)`. An empty separator gives one string per code unit, and each
/// half of a surrogate pair is U+FFFD.
pub fn split(text: &str, separator: &str) -> Vec<String> {
    if !separator.is_empty() {
        return text.split(separator).map(String::from).collect();
    }
    let mut out = Vec::with_capacity(units(text));
    for character in text.chars() {
        if character.len_utf16() == 2 {
            out.push(String::from(LONE));
            out.push(String::from(LONE));
        } else {
            out.push(String::from(character));
        }
    }
    out
}
