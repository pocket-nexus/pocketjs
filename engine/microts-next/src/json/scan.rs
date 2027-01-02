//! The scanner.

use alloc::string::String;

use super::{Error, Text};
use crate::num::{Int, decimal::Literal};

/// What the next value is, by its first character.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// `n`
    Null,
    /// `t` or `f`
    Boolean,
    /// A digit or a minus sign.
    Number,
    /// A quote.
    Text,
    /// `[`
    Array,
    /// `{`
    Object,
}

/// Reads the value of a JSON text part by part.
///
/// The caller asks for the value it wants: [`number`](Scan::number), [`array`](Scan::array) and
/// so on. A value of another kind is passed over and the answer is `None` or `false`, so a
/// decoder that meets a mismatch continues to the end of the text and [`finish`](Scan::finish)
/// reports an error of the text before the decoder reports its mismatch.
///
/// **An error ends the text.** The first one is kept, every later answer is `None` or `false`,
/// and every loop over [`item`](Scan::item), [`name`](Scan::name) or [`key`](Scan::key) ends, so
/// a decoder tests for errors once, with `finish`.
///
/// ```
/// use microts::json::Scan;
/// let mut scan = Scan::new(r#"{"xs": [1, 2], "more": null}"#, 64);
/// let mut xs = Vec::new();
/// if scan.object() {
///     while let Some(0) = scan.key(&["xs"]) {
///         if scan.array() {
///             while scan.item() {
///                 xs.extend(scan.whole::<i32>());
///             }
///         }
///     }
/// }
/// assert_eq!((scan.finish(), xs), (Ok(()), vec![1, 2]));
/// ```
///
/// A copy of the scanner reads the same part again. A decoder that searches a discriminant in a
/// copy and then reads the object reads the part twice, and a part inside `n` such objects `2^n`
/// times.
#[derive(Clone, Copy, Debug)]
pub struct Scan<'a> {
    text: &'a str,
    at: usize,
    /// How many more arrays and objects can be opened.
    levels: u32,
    /// The array or object that is open has had no item yet.
    first: bool,
    error: Option<Error>,
}

impl<'a> Scan<'a> {
    /// A scanner before the first character of `text`. One more than `depth` arrays and objects
    /// open at once is [`Error::Depth`].
    pub fn new(text: &'a str, depth: u32) -> Self {
        Scan {
            text,
            at: 0,
            levels: depth,
            first: false,
            error: None,
        }
    }

    /// Ends the scan: an error that occurred, or white space and nothing else after the value.
    /// Of several errors the first in the text is reported.
    pub fn finish(mut self) -> Result<(), Error> {
        if self.peek().is_some() {
            self.fail(Error::Syntax);
        }
        self.error.map_or(Ok(()), Err)
    }

    /// The kind of the next value. `None` at the end of the text and at a character that starts
    /// no value; passing over it is an error.
    pub fn kind(&mut self) -> Option<Kind> {
        Some(match self.peek()? {
            b'n' => Kind::Null,
            b't' | b'f' => Kind::Boolean,
            b'-' | b'0'..=b'9' => Kind::Number,
            b'"' => Kind::Text,
            b'[' => Kind::Array,
            b'{' => Kind::Object,
            _ => return None,
        })
    }

    /// Takes a `null`. Another value stays the next one.
    pub fn null(&mut self) -> bool {
        self.word("null")
    }

    /// A boolean.
    #[inline(never)]
    pub fn boolean(&mut self) -> Option<bool> {
        if self.word("true") {
            return Some(true);
        }
        if self.word("false") {
            return Some(false);
        }
        self.skip();
        None
    }

    /// A number as the nearest double. `-0` is -0, and a magnitude beyond the doubles is infinite.
    #[inline(never)]
    pub fn number(&mut self) -> Option<f64> {
        let (negative, literal) = self.literal()?;
        let value = literal.value();
        Some(if negative { -value } else { value })
    }

    /// A number whose nearest double is a whole number of the type `T`; another number is passed
    /// over. The result is the one of a conversion of [`number`](Scan::number) to `T`, and no
    /// arithmetic on doubles is linked. An `i64` or `u64` holds magnitudes up to 2^53, a `usize`
    /// the values of a `u32`, and -0 is 0.
    #[inline(never)]
    pub fn whole<T: Whole>(&mut self) -> Option<T> {
        self.signed().and_then(T::of)
    }

    #[inline(never)]
    fn signed(&mut self) -> Option<i64> {
        let (negative, literal) = self.literal()?;
        // At most 2^53.
        let value = literal.whole()? as i64;
        Some(if negative { -value } else { value })
    }

    /// A string as a part of the text, for a comparison or a copy.
    pub fn text(&mut self) -> Option<Text<'a>> {
        if self.peek() == Some(b'"') {
            return self.token();
        }
        self.skip();
        None
    }

    /// A string.
    #[inline(never)]
    pub fn string(&mut self) -> Option<String> {
        self.text().map(|text| text.owned())
    }

    /// The position of a string in `texts`; another string is passed over.
    #[inline(never)]
    pub fn one_of(&mut self, texts: &[&str]) -> Option<usize> {
        self.text()?.position(texts)
    }

    /// Enters an array. [`item`](Scan::item) leaves it.
    pub fn array(&mut self) -> bool {
        self.open(b'[')
    }

    /// Enters an object. [`name`](Scan::name) or [`key`](Scan::key) leaves it.
    pub fn object(&mut self) -> bool {
        self.open(b'{')
    }

    /// True before each element of the array that is open; the caller then reads or passes over
    /// one value. False at the end of the array.
    pub fn item(&mut self) -> bool {
        self.more(b']')
    }

    /// The name of the next member of the object that is open; the caller then reads or passes
    /// over one value. `None` at the end of the object. A name can occur again: the last value
    /// counts, at the place of the first.
    #[inline(never)]
    pub fn name(&mut self) -> Option<Text<'a>> {
        if !self.more(b'}') {
            return None;
        }
        if self.peek() == Some(b'"') {
            let name = self.token();
            if self.take(b':') {
                return name;
            }
        }
        self.fail(Error::Syntax);
        None
    }

    /// The position in `names` of the name of the next member that has one of them. Members with
    /// other names are passed over. `None` at the end of the object.
    #[inline(never)]
    pub fn key(&mut self, names: &[&str]) -> Option<usize> {
        loop {
            let position = self.name()?.position(names);
            if position.is_some() {
                return position;
            }
            self.skip();
        }
    }

    /// Passes over one value and checks it.
    #[inline(never)]
    pub fn skip(&mut self) {
        match self.kind() {
            Some(Kind::Array) => {
                self.array();
                while self.item() {
                    self.skip();
                }
            }
            Some(Kind::Object) => {
                self.object();
                while self.name().is_some() {
                    self.skip();
                }
            }
            Some(Kind::Text) => {
                self.token();
            }
            Some(Kind::Number) => {
                self.literal();
            }
            _ => {
                if !(self.word("null") || self.word("true") || self.word("false")) {
                    self.fail(Error::Syntax);
                }
            }
        }
    }

    /// Records the first error and moves to the end of the text.
    #[cold]
    #[inline(never)]
    fn fail(&mut self, error: Error) {
        self.error.get_or_insert(error);
        self.at = self.text.len();
    }

    /// The first character after white space.
    #[inline(never)]
    fn peek(&mut self) -> Option<u8> {
        loop {
            let byte = self.text.as_bytes().get(self.at).copied();
            if !matches!(byte, Some(b' ' | b'\n' | b'\r' | b'\t')) {
                return byte;
            }
            self.at += 1;
        }
    }

    fn take(&mut self, byte: u8) -> bool {
        let found = self.peek() == Some(byte);
        self.at += usize::from(found);
        found
    }

    #[inline(never)]
    fn word(&mut self, word: &str) -> bool {
        self.peek();
        let rest = self.text.as_bytes().get(self.at..).unwrap_or(&[]);
        let found = rest.starts_with(word.as_bytes());
        if found {
            self.at += word.len();
        }
        found
    }

    #[inline(never)]
    fn open(&mut self, bracket: u8) -> bool {
        if !self.take(bracket) {
            self.skip();
            return false;
        }
        let Some(levels) = self.levels.checked_sub(1) else {
            self.fail(Error::Depth);
            return false;
        };
        self.levels = levels;
        self.first = true;
        true
    }

    #[inline(never)]
    fn more(&mut self, bracket: u8) -> bool {
        let first = core::mem::replace(&mut self.first, false);
        if self.take(bracket) {
            self.levels += 1;
            return false;
        }
        if first {
            return self.error.is_none();
        }
        // After an error the text has ended, and this failure changes nothing.
        let found = self.take(b',');
        if !found {
            self.fail(Error::Syntax);
        }
        found
    }

    /// The string at an opening quote.
    #[inline(never)]
    fn token(&mut self) -> Option<Text<'a>> {
        let from = self.at + 1;
        let read = Text::read(self.text.get(from..).unwrap_or(""));
        if let Some((text, used)) = read {
            self.at = from + used;
            return Some(text);
        }
        self.fail(Error::Syntax);
        None
    }

    /// The number at the next position, and whether it has a minus sign; a value of another kind
    /// is passed over.
    #[inline(never)]
    fn literal(&mut self) -> Option<(bool, Literal<'a>)> {
        let Some(Kind::Number) = self.kind() else {
            self.skip();
            return None;
        };
        let rest = self.text.as_bytes().get(self.at..).unwrap_or(&[]);
        let unsigned = rest.strip_prefix(b"-").unwrap_or(rest);
        if let Some((literal, used)) = Literal::prefix(unsigned)
            // A prefix in JavaScript's grammar can start or end with its point and can have
            // zeros before its first digit. What follows a prefix is not a part of the number.
            && !matches!(literal.digits(), [b'.', ..] | [.., b'.'] | [b'0', b'0'..=b'9', ..])
        {
            let negative = unsigned.len() < rest.len();
            self.at += usize::from(negative) + used;
            return Some((negative, literal));
        }
        self.fail(Error::Syntax);
        None
    }
}

/// The declared integer types.
pub trait Whole: Int {
    /// A whole number of magnitude up to 2^53 when it is in the range of the type.
    #[doc(hidden)]
    fn of(number: i64) -> Option<Self>;
}

macro_rules! whole {
    ($($ty:ty, $range:ty;)*) => { $(
        impl Whole for $ty {
            #[inline]
            fn of(number: i64) -> Option<Self> {
                <$range>::try_from(number).ok().map(|number| number as $ty)
            }
        }
    )* };
}
whole! {
    i8, i8;
    i16, i16;
    i32, i32;
    i64, i64;
    u8, u8;
    u16, u16;
    u32, u32;
    u64, u64;
    usize, u32;
}
