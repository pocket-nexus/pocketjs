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
//! | `null` | `null` |
//! | array, tuple | `[a,b]` |
//! | object, union | `{k:v,k:v}`, keys in UTF-16 order |
//! | instance of a class | `Name{k:v}`: the name of the class, then the object of its properties; a private name (`#x`) is not one |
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
//!
//! `None` and `()` do not say whether they stand for `undefined` or for `null`, and their
//! [`Canon`] writes `undefined`. Where a type of the source admits `null`, the generated
//! code names a [`Writer`] and writes the value through [`by`].

use alloc::{string::String, vec::Vec};
use core::convert::Infallible;
use core::marker::PhantomData;

use crate::link::{Holds, Link, Nest};
use crate::stack;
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

/// The canonical text of a `T` whose type in the source admits `null`. The writers have the
/// structure of the type down to the last `null`: `Undefined<Null<Own>>` is the one of
/// `T | null | undefined`.
pub trait Writer<T: ?Sized> {
    fn write(value: &T, out: &mut String);

    /// See [`Canon::is_undefined`].
    fn is_undefined(_: &T) -> bool {
        false
    }
}

/// A value whose own text is the one of its type.
pub struct Own;
/// `()` as `null`.
pub struct Nil;
/// An option whose absent value is `null`.
pub struct Null<W>(PhantomData<W>);
/// An option whose absent value is `undefined`.
pub struct Undefined<W>(PhantomData<W>);
/// The elements of an array.
pub struct List<W>(PhantomData<W>);
/// The value in a [`Link`] or a [`Nest`].
pub struct Boxed<W>(PhantomData<W>);

/// A value with the writer of its type.
pub struct By<'a, W, T: ?Sized> {
    value: &'a T,
    writer: PhantomData<W>,
}

pub fn by<W: Writer<T>, T: ?Sized>(value: &T) -> By<'_, W, T> {
    By {
        value,
        writer: PhantomData,
    }
}

impl<W: Writer<T>, T: ?Sized> Canon for By<'_, W, T> {
    fn canon(&self, out: &mut String) {
        W::write(self.value, out);
    }
    fn is_undefined(&self) -> bool {
        W::is_undefined(self.value)
    }
}

impl<T: Canon + ?Sized> Writer<T> for Own {
    fn write(value: &T, out: &mut String) {
        value.canon(out);
    }
    fn is_undefined(value: &T) -> bool {
        value.is_undefined()
    }
}
impl Writer<()> for Nil {
    fn write(_: &(), out: &mut String) {
        out.push_str("null");
    }
}
impl<T, W: Writer<T>> Writer<Option<T>> for Null<W> {
    fn write(value: &Option<T>, out: &mut String) {
        match value {
            Some(value) => W::write(value, out),
            None => out.push_str("null"),
        }
    }
}
impl<T, W: Writer<T>> Writer<Option<T>> for Undefined<W> {
    fn write(value: &Option<T>, out: &mut String) {
        match value {
            Some(value) => W::write(value, out),
            None => out.push_str("undefined"),
        }
    }
    fn is_undefined(value: &Option<T>) -> bool {
        value.is_none()
    }
}
impl<T, L: Holds<T>, W: Writer<T>> Writer<Link<T, L>> for Boxed<W> {
    fn write(value: &Link<T, L>, out: &mut String) {
        stack::check();
        W::write(&**value, out);
    }
    fn is_undefined(value: &Link<T, L>) -> bool {
        W::is_undefined(&**value)
    }
}
impl<T, L: Holds<T>, W: Writer<T>> Writer<Nest<T, L>> for Boxed<W> {
    fn write(value: &Nest<T, L>, out: &mut String) {
        stack::check();
        W::write(&**value, out);
    }
    fn is_undefined(value: &Nest<T, L>) -> bool {
        W::is_undefined(&**value)
    }
}
impl<T, W: Writer<T>> Writer<[T]> for List<W> {
    fn write(value: &[T], out: &mut String) {
        list(out, value.iter().map(by::<W, T>));
    }
}
impl<T, W: Writer<T>> Writer<Vec<T>> for List<W> {
    fn write(value: &Vec<T>, out: &mut String) {
        Self::write(&value[..], out);
    }
}
impl<T, W: Writer<T>, const N: usize> Writer<[T; N]> for List<W> {
    fn write(value: &[T; N], out: &mut String) {
        Self::write(&value[..], out);
    }
}
impl<T, W: Writer<T>, const N: usize> Writer<heapless::Vec<T, N>> for List<W> {
    fn write(value: &heapless::Vec<T, N>, out: &mut String) {
        Self::write(&value[..], out);
    }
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
/// A reference is the value it points to.
impl<T: Canon + ?Sized> Canon for &T {
    fn canon(&self, out: &mut String) {
        (**self).canon(out);
    }
    fn is_undefined(&self) -> bool {
        (**self).is_undefined()
    }
}
/// The value of a field that holds its own type: as deep as the value is nested.
impl<T: Canon, L: Holds<T>> Canon for Link<T, L> {
    fn canon(&self, out: &mut String) {
        stack::check();
        (**self).canon(out);
    }
    fn is_undefined(&self) -> bool {
        (**self).is_undefined()
    }
}
impl<T: Canon, L: Holds<T>> Canon for Nest<T, L> {
    fn canon(&self, out: &mut String) {
        stack::check();
        (**self).canon(out);
    }
    fn is_undefined(&self) -> bool {
        (**self).is_undefined()
    }
}

/// Writes `[a,b]`.
fn list(out: &mut String, items: impl Iterator<Item = impl Canon>) {
    out.push('[');
    for (index, item) in items.enumerate() {
        if index > 0 {
            out.push(',');
        }
        item.canon(out);
    }
    out.push(']');
}

impl<T: Canon> Canon for [T] {
    fn canon(&self, out: &mut String) {
        list(out, self.iter());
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
    ($($first:ident $first_writer:ident $($name:ident $writer:ident)*;)*) => { $(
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
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first, $($name,)* $first_writer: Writer<$first>, $($writer: Writer<$name>),*> Writer<($first, $($name,)*)> for ($first_writer, $($writer,)*) {
            fn write(($first, $($name,)*): &($first, $($name,)*), out: &mut String) {
                out.push('[');
                $first_writer::write($first, out);
                $(out.push(','); $writer::write($name, out);)*
                out.push(']');
            }
        }
    )* };
}
tuples! {
    A WA;
    A WA B WB;
    A WA B WB C WC;
    A WA B WB C WC D WD;
    A WA B WB C WC D WD E WE;
    A WA B WB C WC D WD E WE F WF;
    A WA B WB C WC D WD E WE F WF G WG;
    A WA B WB C WC D WD E WE F WF G WG H WH;
    A WA B WB C WC D WD E WE F WF G WG H WH I WI;
    A WA B WB C WC D WD E WE F WF G WG H WH I WI J WJ;
    A WA B WB C WC D WD E WE F WF G WG H WH I WI J WJ K WK;
    A WA B WB C WC D WD E WE F WF G WG H WH I WI J WJ K WK L WL;
}
