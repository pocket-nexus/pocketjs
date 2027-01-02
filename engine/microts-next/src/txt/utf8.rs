//! The way of a text to the host.

use alloc::string::String;

use super::lent::{Str, View};
use super::number::Digits;
use super::owned::push_bytes;
use super::parts::{FormatParts, Part, Sink};
use super::read::{code_point, is_low, pair};

/// Writes texts as UTF-8 behind a `String`.
///
/// Parts follow each other as in a concatenation: half of a pair at the end of one part and its
/// other half at the start of the next are one character. A half that stays alone is U+FFFD, which
/// is the text JavaScript's `toWellFormed` and `TextEncoder` give.
#[derive(Debug)]
pub struct Utf8<'a> {
    out: &'a mut String,
    /// The first half of a pair at the end of what was written; 0 for none.
    high: u16,
}

impl<'a> Utf8<'a> {
    /// A writer that appends to `out`.
    pub fn new(out: &'a mut String) -> Self {
        Utf8 { out, high: 0 }
    }

    /// Ends the text: a half that still waits for the other one is U+FFFD.
    pub fn finish(mut self) {
        self.end_half();
    }

    #[inline]
    fn end_half(&mut self) {
        if self.high != 0 {
            self.join(0);
        }
    }

    /// Writes the half that waits: with the next unit when that is the other half, and alone
    /// otherwise. True when the unit is used.
    #[cold]
    #[inline(never)]
    fn join(&mut self, next: u16) -> bool {
        let high = core::mem::replace(&mut self.high, 0);
        let found = is_low(next);
        self.push(if found { pair(high, next) } else { LONE });
        found
    }

    #[inline(never)]
    fn wide(&mut self, units: &[u16]) {
        let mut units = units;
        if let [first, rest @ ..] = units
            && self.high != 0
            && self.join(*first)
        {
            units = rest;
        }
        self.out.reserve(room(units));
        while let Some((code, rest)) = code_point(units) {
            // A first half at the end waits for the next part.
            if rest.is_empty() && code >> 10 == 0xd800 >> 10 {
                self.high = code as u16;
                return;
            }
            self.push(code);
            units = rest;
        }
    }

    #[inline(never)]
    fn ascii(&mut self, bytes: &[u8]) {
        self.end_half();
        self.out.reserve(bytes.len());
        push_bytes(self.out, bytes);
    }

    #[inline]
    fn push(&mut self, code: u32) {
        self.out
            .push(char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER));
    }
}

/// A half without the other one, which no `char` is.
const LONE: u32 = 0xd800;

/// The room for a wide text in UTF-8. A short one is not counted: it takes up to three bytes a
/// unit. The count is exact without pairs, and has two more bytes for each pair.
fn room(units: &[u16]) -> usize {
    if units.len() <= 32 {
        return 3 * units.len();
    }
    let more = |unit: &u16| usize::from(*unit >= 0x80) + usize::from(*unit >= 0x800);
    units.len() + units.iter().map(more).sum::<usize>()
}

impl Sink for Utf8<'_> {
    #[inline]
    fn text(&mut self, text: Str) {
        match text.0 {
            View::Ascii(ascii) => self.utf8(ascii),
            View::Wide(units) => self.wide(units),
        }
    }

    #[inline]
    fn digits<const N: usize>(&mut self, digits: &Digits<N>) {
        self.ascii(digits.bytes());
    }

    #[inline(never)]
    fn utf8(&mut self, text: &str) {
        // An empty part is no part: the halves on its two sides meet.
        if !text.is_empty() {
            self.end_half();
            self.out.push_str(text);
        }
    }
}

/// A text as an argument of the host: lent when it is narrow, and otherwise written over
/// `scratch`. Two arguments of one call take two scratches.
pub fn utf8<'a>(text: Str<'a>, scratch: &'a mut String) -> &'a str {
    match text.0 {
        View::Ascii(ascii) => ascii,
        View::Wide(units) => {
            scratch.clear();
            let mut out = Utf8::new(scratch);
            out.wide(units);
            out.finish();
            scratch
        }
    }
}

/// A template as an argument of the host: its parts are written over `scratch`, and no text of
/// the program is built. A literal part can be a `str` in UTF-8, which is copied.
pub fn line<P: FormatParts>(scratch: &mut String, parts: P) -> &str {
    scratch.clear();
    let parts = parts.ready();
    let mut out = Utf8::new(scratch);
    parts.write(&mut out);
    out.finish();
    scratch
}
