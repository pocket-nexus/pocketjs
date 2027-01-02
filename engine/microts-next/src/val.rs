//! `val.*`: equality and default values of whole values.

use alloc::{string::String, vec::Vec};
use core::convert::Infallible;

/// Structural equality.
///
/// [`js_eq`](JsEq::js_eq) is std `equals(a, b)`, and on scalars and strings the operator
/// `===`: NaN differs from NaN at every depth, and -0 equals 0. Generated structs compare
/// field by field, generated enums with fields variant by variant.
///
/// **The comparison of two aggregates starts with a test whether both are one place**, as the
/// guest compares the identity of objects first. An object of the program is stored in one
/// place, so a value equals itself at any depth and with NaN inside.
///
/// Two results differ from the guest's, which compares property lists of objects:
/// an absent optional property equals one that holds `undefined`, because both are `None`;
/// and a copy of a value that contains NaN differs from the value, where the guest has one
/// object for both.
///
/// `Rhs` differs from `Self` for strings, so that a lent string is compared with an owned
/// one without a copy.
pub trait JsEq<Rhs: ?Sized = Self> {
    fn js_eq(&self, other: &Rhs) -> bool;

    /// SameValueZero, the comparison of `Array.prototype.includes`: as
    /// [`js_eq`](JsEq::js_eq), and NaN equals NaN when the value itself is a float.
    #[inline]
    fn same_value_zero(&self, other: &Rhs) -> bool {
        self.js_eq(other)
    }
}

/// The default value of a type, which an array read outside the array yields: zero, false,
/// the empty string or array, `None`, the first variant of an enum, and a struct of
/// defaults.
///
/// `core::default::Default` does not fit: it is not implemented for arrays longer than 32
/// elements, which the type `[T, T, …]` can be.
pub trait JsDefault {
    fn js_default() -> Self;
}

/// A generated enum without fields: a closed set of string, number and boolean literals. Equality,
/// default, text and canonical text follow from it through [`js_enum!`](crate::js_enum).
pub trait JsEnum: Copy + PartialEq {
    /// The variant declared first.
    const FIRST: Self;
    /// The literal the variant stands for, as `String(literal)` prints it.
    fn name(self) -> &'static str;
    /// The literal is a string, not a number or a boolean.
    #[inline]
    fn is_string(self) -> bool {
        true
    }
}

/// `val.equals`.
#[inline]
pub fn equals<A: JsEq<B> + ?Sized, B: ?Sized>(a: &A, b: &B) -> bool {
    a.js_eq(b)
}

/// `val.default`.
#[inline]
pub fn default<T: JsDefault>() -> T {
    T::js_default()
}

/// The value of a place, which keeps the default value of its type.
#[inline]
pub fn take<T: JsDefault>(place: &mut T) -> T {
    core::mem::replace(place, T::js_default())
}

macro_rules! scalar {
    ($($ty:ty: $default:expr;)*) => { $(
        impl JsEq for $ty {
            #[inline]
            fn js_eq(&self, other: &Self) -> bool { self == other }
        }
        impl JsDefault for $ty {
            #[inline]
            fn js_default() -> Self { $default }
        }
    )* };
}
scalar! {
    i8: 0; i16: 0; i32: 0; i64: 0;
    u8: 0; u16: 0; u32: 0; u64: 0; usize: 0;
    bool: false;
    (): ();
}

macro_rules! float {
    ($($ty:ty)*) => { $(
        impl JsEq for $ty {
            #[inline]
            fn js_eq(&self, other: &Self) -> bool { self == other }
            #[inline]
            fn same_value_zero(&self, other: &Self) -> bool {
                self == other || (self.is_nan() && other.is_nan())
            }
        }
        impl JsDefault for $ty {
            #[inline]
            fn js_default() -> Self { 0.0 }
        }
    )* };
}
float!(f32 f64);

/// Implements [`JsEq`], [`JsDefault`], [`JsDisplay`](crate::text::JsDisplay) and, with the
/// feature `canon`, `Canon` for types that implement [`JsEnum`]. Generated code calls it
/// once per enum: `microts::js_enum!(Phase);`.
///
/// A macro rather than implementations for every `JsEnum`: those would overlap with the
/// implementations for `&T`.
#[macro_export]
macro_rules! js_enum {
    ($($ty:ty),* $(,)?) => { $(
        impl $crate::val::JsEq for $ty {
            #[inline]
            fn js_eq(&self, other: &Self) -> bool { self == other }
        }
        impl $crate::val::JsDefault for $ty {
            #[inline]
            fn js_default() -> Self { <$ty as $crate::val::JsEnum>::FIRST }
        }
        impl $crate::text::JsDisplay for $ty {
            #[inline]
            fn fmt_js(&self, out: &mut $crate::String) {
                out.push_str($crate::val::JsEnum::name(*self));
            }
            #[inline]
            fn reserve_hint(&self) -> usize { $crate::val::JsEnum::name(*self).len() }
        }
        $crate::__js_enum_canon!($ty);
    )* };
}

#[cfg(feature = "canon")]
#[doc(hidden)]
#[macro_export]
macro_rules! __js_enum_canon {
    ($ty:ty) => {
        impl $crate::canon::Canon for $ty {
            fn canon(&self, out: &mut $crate::String) {
                $crate::canon::literal(out, *self);
            }
        }
    };
}
#[cfg(not(feature = "canon"))]
#[doc(hidden)]
#[macro_export]
macro_rules! __js_enum_canon {
    ($ty:ty) => {};
}

macro_rules! string_eq {
    ($([$($generics:tt)*] $a:ty, $b:ty;)*) => { $(
        impl<$($generics)*> JsEq<$b> for $a {
            #[inline]
            fn js_eq(&self, other: &$b) -> bool { self[..] == other[..] }
        }
    )* };
}
string_eq! {
    [] str, str;
    [] str, String;
    [] String, str;
    [] String, String;
    ['a] String, &'a str;
    ['a] &'a str, str;
    ['a] &'a str, String;
    ['a, 'b] &'a str, &'b str;
    [const N: usize] heapless::String<N>, str;
    [const N: usize, const M: usize] heapless::String<N>, heapless::String<M>;
}
impl JsDefault for String {
    #[inline]
    fn js_default() -> Self {
        String::new()
    }
}
impl JsDefault for &str {
    #[inline]
    fn js_default() -> Self {
        ""
    }
}
impl<const N: usize> JsDefault for heapless::String<N> {
    #[inline]
    fn js_default() -> Self {
        heapless::String::new()
    }
}

/// The type of a value no program point has, such as the element of an array that stays empty.
impl JsEq for Infallible {
    fn js_eq(&self, _: &Self) -> bool {
        match *self {}
    }
}

impl<T: JsEq> JsEq for Option<T> {
    fn js_eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Some(a), Some(b)) => a.js_eq(b),
            (None, None) => true,
            _ => false,
        }
    }
    fn same_value_zero(&self, other: &Self) -> bool {
        match (self, other) {
            (Some(a), Some(b)) => a.same_value_zero(b),
            (None, None) => true,
            _ => false,
        }
    }
}
impl<T> JsDefault for Option<T> {
    #[inline]
    fn js_default() -> Self {
        None
    }
}

impl<T: JsEq> JsEq for [T] {
    fn js_eq(&self, other: &Self) -> bool {
        core::ptr::eq(self, other)
            || self.len() == other.len() && self.iter().zip(other).all(|(a, b)| a.js_eq(b))
    }
}
impl<T: JsEq> JsEq for Vec<T> {
    #[inline]
    fn js_eq(&self, other: &Self) -> bool {
        self[..].js_eq(&other[..])
    }
}
/// A lent array is compared with an array in its own storage.
impl<T: JsEq> JsEq<Vec<T>> for [T] {
    #[inline]
    fn js_eq(&self, other: &Vec<T>) -> bool {
        self.js_eq(&other[..])
    }
}
impl<T: JsEq> JsEq<[T]> for Vec<T> {
    #[inline]
    fn js_eq(&self, other: &[T]) -> bool {
        self[..].js_eq(other)
    }
}
impl<T: JsEq, const N: usize> JsEq for [T; N] {
    #[inline]
    fn js_eq(&self, other: &Self) -> bool {
        self[..].js_eq(&other[..])
    }
}
impl<T: JsEq, const N: usize> JsEq for heapless::Vec<T, N> {
    #[inline]
    fn js_eq(&self, other: &Self) -> bool {
        self[..].js_eq(&other[..])
    }
}
impl<T> JsDefault for Vec<T> {
    #[inline]
    fn js_default() -> Self {
        Vec::new()
    }
}
impl<T, const N: usize> JsDefault for heapless::Vec<T, N> {
    #[inline]
    fn js_default() -> Self {
        heapless::Vec::new()
    }
}
impl<T: JsDefault, const N: usize> JsDefault for [T; N] {
    fn js_default() -> Self {
        core::array::from_fn(|_| T::js_default())
    }
}

macro_rules! tuples {
    ($($($name:ident $index:tt)*;)*) => { $(
        impl<$($name: JsEq),*> JsEq for ($($name,)*) {
            fn js_eq(&self, other: &Self) -> bool {
                core::ptr::eq(self, other) || $(self.$index.js_eq(&other.$index))&&*
            }
        }
        impl<$($name: JsDefault),*> JsDefault for ($($name,)*) {
            fn js_default() -> Self { ($($name::js_default(),)*) }
        }
    )* };
}
tuples! {
    A 0;
    A 0 B 1;
    A 0 B 1 C 2;
    A 0 B 1 C 2 D 3;
    A 0 B 1 C 2 D 3 E 4;
    A 0 B 1 C 2 D 3 E 4 F 5;
    A 0 B 1 C 2 D 3 E 4 F 5 G 6;
    A 0 B 1 C 2 D 3 E 4 F 5 G 6 H 7;
    A 0 B 1 C 2 D 3 E 4 F 5 G 6 H 7 I 8;
    A 0 B 1 C 2 D 3 E 4 F 5 G 6 H 7 I 8 J 9;
    A 0 B 1 C 2 D 3 E 4 F 5 G 6 H 7 I 8 J 9 K 10;
    A 0 B 1 C 2 D 3 E 4 F 5 G 6 H 7 I 8 J 9 K 10 L 11;
}
