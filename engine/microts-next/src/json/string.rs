//! String tokens.

use alloc::{borrow::Cow, string::String};

/// A string of a JSON text that [`Scan`](super::Scan) has checked. It borrows the text, and a
/// comparison with [`is`](Text::is) allocates nothing.
#[derive(Clone, Copy, Debug)]
pub struct Text<'a> {
    /// The characters between the quotes.
    raw: &'a str,
    /// The bytes of the value. Every escape is longer than the character it writes, so a token
    /// has an escape exactly when its value is shorter.
    len: usize,
}

impl<'a> Text<'a> {
    /// The token after an opening quote at the start of `text`, and the length of the token with
    /// its closing quote. `None` when a character or an escape is not one of JSON, or when the
    /// text ends first.
    #[inline(never)]
    pub(super) fn read(text: &'a str) -> Option<(Self, usize)> {
        let bytes = text.as_bytes();
        let (mut at, mut saved) = (0, 0);
        loop {
            match bytes.get(at)? {
                b'"' => break,
                b'\\' => {
                    let (character, used) = escape(bytes.get(at + 1..)?)?;
                    at += 1 + used;
                    saved += 1 + used - character.len_utf8();
                }
                0..=0x1f => return None,
                _ => at += 1,
            }
        }
        let raw = text.get(..at)?;
        let len = at - saved;
        Some((Text { raw, len }, at + 1))
    }

    /// The value equals `text`.
    pub fn is(&self, text: &str) -> bool {
        if self.len != text.len() {
            return false;
        }
        match self.plain() {
            Some(plain) => plain == text,
            None => self.same(text),
        }
    }

    /// The comparison of a value that is written with an escape.
    #[cold]
    #[inline(never)]
    fn same(&self, mut text: &str) -> bool {
        let (mut rest, mut buffer) = (self.raw, [0; 4]);
        while let Some((plain, character)) = part(&mut rest) {
            let after = text
                .strip_prefix(plain)
                .and_then(|text| text.strip_prefix(&*character.encode_utf8(&mut buffer)));
            let Some(after) = after else {
                return false;
            };
            text = after;
        }
        text == rest
    }

    /// The position of the value in `texts`.
    #[inline(never)]
    pub fn position(&self, texts: &[&str]) -> Option<usize> {
        texts.iter().position(|text| self.is(text))
    }

    /// The value as a part of the JSON text; `None` when it is written with an escape.
    pub fn plain(&self) -> Option<&'a str> {
        (self.len == self.raw.len()).then_some(self.raw)
    }

    /// The value, copied when it is written with an escape.
    pub fn lent(&self) -> Cow<'a, str> {
        match self.plain() {
            Some(plain) => Cow::Borrowed(plain),
            None => Cow::Owned(self.owned()),
        }
    }

    /// The value as a new string, in one allocation of its exact length.
    #[inline(never)]
    pub fn owned(&self) -> String {
        let mut out = String::with_capacity(self.len);
        let (mut rest, mut buffer) = (self.raw, [0; 4]);
        while let Some((plain, character)) = part(&mut rest) {
            out.push_str(plain);
            out.push_str(character.encode_utf8(&mut buffer));
        }
        out.push_str(rest);
        out
    }
}

/// Takes the characters before the first escape of a checked token and the character it writes.
/// `None` without an escape.
#[inline(never)]
fn part<'a>(rest: &mut &'a str) -> Option<(&'a str, char)> {
    let (plain, after) = rest.split_once('\\')?;
    let (character, used) = escape(after.as_bytes())?;
    *rest = after.get(used..)?;
    Some((plain, character))
}

/// The character that the bytes after a backslash write, and their number. Two escapes that
/// write a surrogate pair are one character; another half is U+FFFD.
#[inline(never)]
fn escape(bytes: &[u8]) -> Option<(char, usize)> {
    let character = match bytes.first()? {
        byte @ (b'"' | b'\\' | b'/') => char::from(*byte),
        b'b' => '\u{8}',
        b'f' => '\u{c}',
        b'n' => '\n',
        b'r' => '\r',
        b't' => '\t',
        b'u' => {
            let unit = hex(bytes.get(1..5)?)?;
            if unit >> 10 == 0xd800 >> 10
                && let Some([b'\\', b'u', digits @ ..]) = bytes.get(5..11)
                && let Some(low) = hex(digits)
                && low >> 10 == 0xdc00 >> 10
            {
                let code = 0x10000 + ((unit & 0x3ff) << 10 | low & 0x3ff);
                return Some((char::from_u32(code)?, 11));
            }
            let character = char::from_u32(unit).unwrap_or(char::REPLACEMENT_CHARACTER);
            return Some((character, 5));
        }
        _ => return None,
    };
    Some((character, 1))
}

/// The number that hexadecimal digits write.
fn hex(digits: &[u8]) -> Option<u32> {
    digits.iter().try_fold(0, |value, digit| {
        Some(value << 4 | char::from(*digit).to_digit(16)?)
    })
}
