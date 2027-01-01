//! The canonical observation text of the conformance harness (feature `canon`).
//!
//! The guest, the interpreter and the native program print each observed value in this
//! form, and a case passes when the three texts are equal byte by byte.
//!
//! | Value | Text |
//! |---|---|
//! | integer | decimal |
//! | `f64` | `Number.prototype.toString`: `1` for 1.0, `0` for -0, `NaN`, `-Infinity` |
//! | `f32` | the text of the `f64` of the same value: `0.10000000149011612` for `0.1f32` |
//! | `bool` | `true`, `false` |
//! | string | `JSON.stringify(text)` |
//! | enum without fields | the literal: a string as above, a number as above |
//! | `void`, absent value | `undefined` |
//! | array, tuple | `[a,b]` |
//! | object, union | `{k:v,k:v}`, keys in UTF-16 order |
//! | key | an identifier (`[A-Za-z_$][A-Za-z0-9_$]*`) as it is, any other key as a string above |
//!
//! The guest holds an `f32` in a double and cannot tell the two types apart, so the text is
//! that of the double. [`text::format`](crate::text::format), which the application shows,
//! prints the shortest digits of single precision (`0.1`).
//!
//! Choices the specification leaves open:
//!
//! - A property whose value is `undefined` is omitted, whether the type declares it with
//!   `?` or as `T | undefined`. An absent property and one that holds `undefined` are one
//!   value natively.
//! - A tuple is an array. A `heapless` value is the array or string it holds.

use alloc::{boxed::Box, string::String, vec::Vec};
use core::convert::Infallible;

use crate::text::{JsDisplay, compare};
use crate::val::JsEnum;

/// Writes the canonical text of a value.
pub trait Canon {
    fn canon(&self, out: &mut String);

    /// The value is `undefined`. A property that holds it is omitted.
    fn is_undefined(&self) -> bool {
        false
    }
}

/// The canonical text of a value.
pub fn to_string<T: Canon + ?Sized>(value: &T) -> String {
    let mut out = String::new();
    value.canon(&mut out);
    out
}

/// Collects the properties of an object in any order and writes them sorted.
#[derive(Default)]
pub struct ObjectWriter {
    entries: Vec<(&'static str, String)>,
}

impl ObjectWriter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a property, unless it holds `undefined`. The discriminant of a union is
    /// `field("kind", "circle")`.
    pub fn field<T: Canon + ?Sized>(&mut self, key: &'static str, value: &T) -> &mut Self {
        if !value.is_undefined() {
            self.entries.push((key, to_string(value)));
        }
        self
    }

    /// Writes `{k:v,…}`.
    pub fn finish(&mut self, out: &mut String) {
        self.entries.sort_by(|a, b| compare(a.0, b.0));
        out.push('{');
        for (index, (key, value)) in self.entries.drain(..).enumerate() {
            if index > 0 {
                out.push(',');
            }
            if is_identifier(key) {
                out.push_str(key);
            } else {
                string(out, key);
            }
            out.push(':');
            out.push_str(&value);
        }
        out.push('}');
    }
}

/// `[A-Za-z_$][A-Za-z0-9_$]*`.
fn is_identifier(key: &str) -> bool {
    !key.starts_with(|first: char| first.is_ascii_digit())
        && !key.is_empty()
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$'))
}

/// Writes a string as `JSON.stringify` does.
pub fn string(out: &mut String, text: &str) {
    out.push('"');
    for character in text.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0'..='\u{1f}' => {
                out.push_str("\\u00");
                for digit in [character as u32 >> 4, character as u32 & 15] {
                    out.extend(char::from_digit(digit, 16));
                }
            }
            _ => out.push(character),
        }
    }
    out.push('"');
}

/// Writes the literal of an enum without fields.
pub fn literal<E: JsEnum>(out: &mut String, value: E) {
    if value.is_string() {
        string(out, value.name());
    } else {
        out.push_str(value.name());
    }
}

macro_rules! displayed {
    ($($ty:ty)*) => { $(
        impl Canon for $ty {
            fn canon(&self, out: &mut String) { self.fmt_js(out); }
        }
    )* };
}
displayed!(i8 i16 i32 i64 u8 u16 u32 u64 usize f64 bool);

impl Canon for f32 {
    fn canon(&self, out: &mut String) {
        f64::from(*self).fmt_js(out);
    }
}

impl Canon for () {
    fn canon(&self, out: &mut String) {
        self.fmt_js(out);
    }
    fn is_undefined(&self) -> bool {
        true
    }
}
impl Canon for Infallible {
    fn canon(&self, _: &mut String) {
        match *self {}
    }
}

impl Canon for str {
    fn canon(&self, out: &mut String) {
        string(out, self);
    }
}
impl Canon for String {
    fn canon(&self, out: &mut String) {
        string(out, self);
    }
}
impl<const N: usize> Canon for heapless::String<N> {
    fn canon(&self, out: &mut String) {
        string(out, self);
    }
}

impl<T: Canon> Canon for Option<T> {
    fn canon(&self, out: &mut String) {
        match self {
            Some(value) => value.canon(out),
            None => out.push_str("undefined"),
        }
    }
    fn is_undefined(&self) -> bool {
        self.is_none()
    }
}
/// A reference and a box are the value they hold.
impl<T: Canon + ?Sized> Canon for &T {
    fn canon(&self, out: &mut String) {
        (**self).canon(out);
    }
    fn is_undefined(&self) -> bool {
        (**self).is_undefined()
    }
}
impl<T: Canon + ?Sized> Canon for Box<T> {
    fn canon(&self, out: &mut String) {
        (**self).canon(out);
    }
    fn is_undefined(&self) -> bool {
        (**self).is_undefined()
    }
}

impl<T: Canon> Canon for [T] {
    fn canon(&self, out: &mut String) {
        out.push('[');
        for (index, item) in self.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            item.canon(out);
        }
        out.push(']');
    }
}
impl<T: Canon> Canon for Vec<T> {
    fn canon(&self, out: &mut String) {
        self[..].canon(out);
    }
}
impl<T: Canon, const N: usize> Canon for [T; N] {
    fn canon(&self, out: &mut String) {
        self[..].canon(out);
    }
}
impl<T: Canon, const N: usize> Canon for heapless::Vec<T, N> {
    fn canon(&self, out: &mut String) {
        self[..].canon(out);
    }
}

macro_rules! tuples {
    ($($first:ident $($name:ident)*;)*) => { $(
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first: Canon, $($name: Canon),*> Canon for ($first, $($name,)*) {
            fn canon(&self, out: &mut String) {
                let ($first, $($name,)*) = self;
                out.push('[');
                $first.canon(out);
                $(out.push(','); $name.canon(out);)*
                out.push(']');
            }
        }
    )* };
}
tuples! {
    A;
    A B;
    A B C;
    A B C D;
    A B C D E;
    A B C D E F;
    A B C D E F G;
    A B C D E F G H;
    A B C D E F G H I;
    A B C D E F G H I J;
    A B C D E F G H I J K;
    A B C D E F G H I J K L;
}
