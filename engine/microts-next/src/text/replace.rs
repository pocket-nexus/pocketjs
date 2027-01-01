//! `replace` and `replaceAll` with string patterns.

use alloc::{string::String, vec::Vec};

/// A piece of an expanded replacement.
enum Piece<'a> {
    Text(&'a str),
    /// `$&`: the match.
    Match,
    /// `` $` ``: the text before the match.
    Before,
    /// `$'`: the text after the match.
    After,
}

/// Splits a replacement at `$$`, `$&`, `` $` `` and `$'`. `$1` and `$<name>` have no meaning
/// for a string pattern and stay as written.
fn expand<'a>(replacement: &'a str, mut emit: impl FnMut(Piece<'a>)) {
    let mut rest = replacement;
    while let Some(dollar) = rest.find('$') {
        let piece = match rest.as_bytes().get(dollar + 1) {
            Some(b'$') => Piece::Text("$"),
            Some(b'&') => Piece::Match,
            Some(b'`') => Piece::Before,
            Some(b'\'') => Piece::After,
            _ => {
                emit(Piece::Text(&rest[..=dollar]));
                rest = &rest[dollar + 1..];
                continue;
            }
        };
        emit(Piece::Text(&rest[..dollar]));
        emit(piece);
        rest = &rest[dollar + 2..];
    }
    emit(Piece::Text(rest));
}

/// Appends the replacement of the match at `byte`.
fn push_expanded(out: &mut String, replacement: &str, text: &str, byte: usize, pattern: &str) {
    expand(replacement, |piece| {
        out.push_str(match piece {
            Piece::Text(text) => text,
            Piece::Match => pattern,
            Piece::Before => &text[..byte],
            Piece::After => &text[byte + pattern.len()..],
        });
    });
}

/// `text.replace(pattern, replacement)`: replaces the first match.
pub fn replace(text: &str, pattern: &str, replacement: &str) -> String {
    let Some(byte) = text.find(pattern) else {
        return text.into();
    };
    let mut out = String::with_capacity(text.len() - pattern.len() + replacement.len());
    out.push_str(&text[..byte]);
    push_expanded(&mut out, replacement, text, byte, pattern);
    out.push_str(&text[byte + pattern.len()..]);
    out
}

/// `text.replaceAll(pattern, replacement)`. An empty pattern matches before every code unit
/// and at the end, also between the halves of a surrogate pair.
pub fn replace_all(text: &str, pattern: &str, replacement: &str) -> String {
    if pattern.is_empty() {
        return replace_between_units(text, replacement);
    }
    let mut out = String::with_capacity(text.len());
    let mut copied = 0;
    for (byte, _) in text.match_indices(pattern) {
        out.push_str(&text[copied..byte]);
        push_expanded(&mut out, replacement, text, byte, pattern);
        copied = byte + pattern.len();
    }
    out.push_str(&text[copied..]);
    out
}

/// `replaceAll` with an empty pattern. The result is built in code units: two halves that
/// the replacement leaves next to each other are a character again.
fn replace_between_units(text: &str, replacement: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out: Vec<u16> = Vec::with_capacity(units.len());
    for index in 0..=units.len() {
        let (before, after) = units.split_at(index);
        expand(replacement, |piece| match piece {
            Piece::Text(text) => out.extend(text.encode_utf16()),
            Piece::Match => {}
            Piece::Before => out.extend_from_slice(before),
            Piece::After => out.extend_from_slice(after),
        });
        out.extend(after.first());
    }
    String::from_utf16_lossy(&out)
}
