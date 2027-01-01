//! Conversion of values to text as `String(value)` and template literals do it.

use alloc::{boxed::Box, string::String, vec::Vec};

use super::{cap_push, number};
use crate::sealed::Sealed;

/// The text JavaScript gives a value in a template literal or a string concatenation.
///
/// | Value | Text |
/// |---|---|
/// | integer | decimal digits |
/// | float | `Number.prototype.toString` |
/// | `Option` | the value, or `undefined` |
/// | array, tuple | the elements joined with `,`; an absent element is empty |
/// | enum without fields | [`JsEnum::name`](crate::val::JsEnum::name) |
///
/// **An `f32` prints the shortest text that reads back as the same `f32`.** The guest
/// holds an `f32` in a double. The two texts are equal for a value the author wrote
/// (`0.1`); a value the guest rounded with `f32(x)` prints there with the digits of the
/// double (`0.10000000149011612`) and here as `0.1`.
pub trait JsDisplay {
    /// Appends the text of the value.
    fn fmt_js(&self, out: &mut String);

    /// Appends the text of the value as an element of `Array.prototype.join`, where an
    /// absent value is empty.
    #[inline]
    fn fmt_element(&self, out: &mut String) {
        self.fmt_js(out);
    }

    /// The bytes [`format`] and [`append`] reserve for the value: exact where the length is
    /// cheap to compute, 0 for arrays.
    #[inline]
    fn reserve_hint(&self) -> usize {
        0
    }
}

macro_rules! integer {
    ($($ty:ty, $write:ident, $wide:ty;)*) => { $(
        impl JsDisplay for $ty {
            #[inline]
            fn fmt_js(&self, out: &mut String) {
                #[allow(unused_comparisons, reason = "the macro covers unsigned types")]
                let negative = *self < 0;
                // The negation is modular: the magnitude of the minimum fits the unsigned type.
                let bits = *self as $wide;
                number::$write(out, if negative { bits.wrapping_neg() } else { bits }, negative);
            }
            #[inline]
            fn reserve_hint(&self) -> usize {
                #[allow(unused_comparisons, reason = "the macro covers unsigned types")]
                let sign = usize::from(*self < 0);
                let bits = *self as $wide;
                let magnitude = if sign == 1 { bits.wrapping_neg() } else { bits };
                sign + magnitude.checked_ilog10().unwrap_or(0) as usize + 1
            }
        }
    )* };
}
integer! {
    i8, write_u32, u32;
    i16, write_u32, u32;
    i32, write_u32, u32;
    u8, write_u32, u32;
    u16, write_u32, u32;
    u32, write_u32, u32;
    i64, write_u64, u64;
    u64, write_u64, u64;
    usize, write_u64, u64;
}

macro_rules! float {
    ($($ty:ty)*) => { $(
        impl JsDisplay for $ty {
            fn fmt_js(&self, out: &mut String) {
                out.push_str(ryu_js::Buffer::new().format(*self));
            }
            /// Covers values of up to eight characters; a longer text grows the string.
            #[inline]
            fn reserve_hint(&self) -> usize { 8 }
        }
    )* };
}
float!(f32 f64);

impl JsDisplay for bool {
    fn fmt_js(&self, out: &mut String) {
        out.push_str(if *self { "true" } else { "false" });
    }
    #[inline]
    fn reserve_hint(&self) -> usize {
        5
    }
}

impl JsDisplay for core::convert::Infallible {
    fn fmt_js(&self, _: &mut String) {
        match *self {}
    }
}

impl JsDisplay for () {
    fn fmt_js(&self, out: &mut String) {
        out.push_str("undefined");
    }
    fn fmt_element(&self, _: &mut String) {}
}

macro_rules! string {
    ($([$($generics:tt)*] $ty:ty;)*) => { $(
        impl<$($generics)*> JsDisplay for $ty {
            #[inline]
            fn fmt_js(&self, out: &mut String) { out.push_str(self); }
            #[inline]
            fn reserve_hint(&self) -> usize { self.len() }
        }
    )* };
}
string! {
    [] str;
    [] &str;
    [] String;
    [const N: usize] heapless::String<N>;
}

impl<T: JsDisplay> JsDisplay for Option<T> {
    fn fmt_js(&self, out: &mut String) {
        match self {
            Some(value) => value.fmt_js(out),
            None => out.push_str("undefined"),
        }
    }
    fn fmt_element(&self, out: &mut String) {
        if let Some(value) = self {
            value.fmt_element(out);
        }
    }
    fn reserve_hint(&self) -> usize {
        self.as_ref().map_or("undefined".len(), T::reserve_hint)
    }
}

impl<T: JsDisplay> JsDisplay for Box<T> {
    fn fmt_js(&self, out: &mut String) {
        (**self).fmt_js(out);
    }
    fn fmt_element(&self, out: &mut String) {
        (**self).fmt_element(out);
    }
    fn reserve_hint(&self) -> usize {
        (**self).reserve_hint()
    }
}

impl<T: JsDisplay> JsDisplay for [T] {
    fn fmt_js(&self, out: &mut String) {
        join_into(out, self, ",");
    }
}
impl<T: JsDisplay> JsDisplay for Vec<T> {
    fn fmt_js(&self, out: &mut String) {
        join_into(out, self, ",");
    }
}
impl<T: JsDisplay, const N: usize> JsDisplay for heapless::Vec<T, N> {
    fn fmt_js(&self, out: &mut String) {
        join_into(out, self, ",");
    }
}
impl<T: JsDisplay, const N: usize> JsDisplay for [T; N] {
    fn fmt_js(&self, out: &mut String) {
        join_into(out, self, ",");
    }
}

/// Appends the elements with a separator between them.
pub(crate) fn join_into<T: JsDisplay>(out: &mut String, items: &[T], separator: &str) {
    for (index, item) in items.iter().enumerate() {
        if index > 0 {
            out.push_str(separator);
        }
        item.fmt_element(out);
    }
}

/// The operands of [`format`] and [`append`]: a tuple of 1 to 12 references. [`Group`] holds
/// more.
pub trait FormatParts {
    fn reserve_hint(&self) -> usize;
    fn fmt_parts(&self, out: &mut String);
}

macro_rules! tuples {
    ($($first:ident $($name:ident)*;)*) => { $(
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first: JsDisplay, $($name: JsDisplay),*> JsDisplay for ($first, $($name,)*) {
            fn fmt_js(&self, out: &mut String) {
                let ($first, $($name,)*) = self;
                $first.fmt_element(out);
                $(out.push(','); $name.fmt_element(out);)*
            }
        }
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first: JsDisplay + ?Sized, $($name: JsDisplay + ?Sized),*> FormatParts for (&$first, $(&$name,)*) {
            #[inline]
            fn reserve_hint(&self) -> usize {
                let ($first, $($name,)*) = self;
                $first.reserve_hint() $(+ $name.reserve_hint())*
            }
            #[inline]
            fn fmt_parts(&self, out: &mut String) {
                let ($first, $($name,)*) = self;
                $first.fmt_js(out);
                $($name.fmt_js(out);)*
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

/// A new string holding the text of every operand, as a template literal concatenates
/// them: `format((&name, ": ", &count))`. The string is allocated once when the operands
/// have exact lengths.
pub fn format<P: FormatParts>(parts: P) -> String {
    let mut out = String::with_capacity(parts.reserve_hint());
    parts.fmt_parts(&mut out);
    out
}

/// A string that grows: `String`, and `heapless::String<N>` under the rule of
/// [`cap_from`](super::cap_from).
pub trait TextBuf: Sealed {
    fn append_parts<P: FormatParts>(&mut self, parts: P);
}
impl Sealed for String {}
impl TextBuf for String {
    fn append_parts<P: FormatParts>(&mut self, parts: P) {
        self.reserve(parts.reserve_hint());
        parts.fmt_parts(self);
    }
}
impl<const N: usize> TextBuf for heapless::String<N> {
    fn append_parts<P: FormatParts>(&mut self, parts: P) {
        cap_push(self, &format(parts));
    }
}

/// Appends the text of every operand to `out`.
pub fn append<B: TextBuf, P: FormatParts>(out: &mut B, parts: P) {
    out.append_parts(parts);
}

/// Several operands as one, for a call of [`format`] or [`append`] with more than 12:
/// `format((&a, &Group((&b, &c))))`.
pub struct Group<P>(pub P);
impl<P: FormatParts> JsDisplay for Group<P> {
    fn fmt_js(&self, out: &mut String) {
        self.0.fmt_parts(out);
    }
    fn reserve_hint(&self) -> usize {
        self.0.reserve_hint()
    }
}
