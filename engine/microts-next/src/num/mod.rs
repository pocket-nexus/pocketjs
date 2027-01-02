//! `num.*`: scalar arithmetic that is not a plain Rust operator.
//!
//! `num.cast` has no function. A conversion between numeric types is the Rust operator
//! `as`: float to integer truncates toward zero and saturates, NaN gives 0; integer to
//! integer wraps; `f64` to `f32` rounds to nearest. The guest converts to `usize` as to
//! `u32`, which is `x as u32 as usize` on a target with 64-bit addresses.

pub(crate) mod decimal;
mod parse;

pub use parse::{from_string, parse_float, parse_int};

use crate::sealed::Sealed;

/// Every integer and float type of the language.
pub trait Number: Sealed + Copy {
    fn minimum(self, other: Self) -> Self;
    fn maximum(self, other: Self) -> Self;
    fn absolute(self) -> Self;
    fn sign_of(self) -> Self;
    fn nan(self) -> bool;
    fn finite(self) -> bool;
    fn integral(self) -> bool;
    /// Less than zero; false for NaN and -0.
    fn negative(self) -> bool;
}

/// The integer types.
pub trait Int: Number {
    fn divide(self, divisor: Self) -> Self;
    fn remainder(self, divisor: Self) -> Self;
    /// The magnitude, and true for a negative value.
    fn magnitude(self) -> (u64, bool);
}

/// `f32` and `f64`.
pub trait Float: Number {
    fn to_f64(self) -> f64;
    fn trunc_i32(self) -> i32;
    fn floor_i32(self) -> i32;
    fn ceil_i32(self) -> i32;
    fn round_i32(self) -> i32;
}

macro_rules! integer {
    ($($ty:ty, $abs:expr, $sign:expr;)*) => { $(
        impl Sealed for $ty {}
        impl Number for $ty {
            #[inline]
            fn minimum(self, other: Self) -> Self { Ord::min(self, other) }
            #[inline]
            fn maximum(self, other: Self) -> Self { Ord::max(self, other) }
            #[inline]
            fn absolute(self) -> Self { $abs(self) }
            #[inline]
            fn sign_of(self) -> Self { $sign(self) }
            #[inline]
            fn nan(self) -> bool { false }
            #[inline]
            fn finite(self) -> bool { true }
            #[inline]
            fn integral(self) -> bool { true }
            #[inline]
            #[allow(unused_comparisons, reason = "the macro covers unsigned types")]
            fn negative(self) -> bool { self < 0 }
        }
        impl Int for $ty {
            #[inline]
            fn divide(self, divisor: Self) -> Self {
                if divisor == 0 { 0 } else { self.wrapping_div(divisor) }
            }
            #[inline]
            fn remainder(self, divisor: Self) -> Self {
                if divisor == 0 { 0 } else { self.wrapping_rem(divisor) }
            }
            #[inline]
            fn magnitude(self) -> (u64, bool) {
                #[allow(unused_comparisons, reason = "the macro covers unsigned types")]
                let negative = self < 0;
                // The negation is modular: the magnitude of the minimum fits `u64`.
                let bits = self as u64;
                (if negative { bits.wrapping_neg() } else { bits }, negative)
            }
        }
    )* };
}
integer! {
    i8, i8::wrapping_abs, i8::signum;
    i16, i16::wrapping_abs, i16::signum;
    i32, i32::wrapping_abs, i32::signum;
    i64, i64::wrapping_abs, i64::signum;
    u8, core::convert::identity, |x: u8| x.min(1);
    u16, core::convert::identity, |x: u16| x.min(1);
    u32, core::convert::identity, |x: u32| x.min(1);
    u64, core::convert::identity, |x: u64| x.min(1);
    usize, core::convert::identity, |x: usize| x.min(1);
}

macro_rules! float {
    ($($ty:ty, $trunc:path;)*) => { $(
        impl Sealed for $ty {}
        impl Number for $ty {
            fn minimum(self, other: Self) -> Self {
                // Equal operands are two zeros or one value; of two zeros -0 is the smaller.
                if self.is_nan() || self < other || (self == other && self.is_sign_negative()) { self } else { other }
            }
            fn maximum(self, other: Self) -> Self {
                if self.is_nan() || self > other || (self == other && self.is_sign_positive()) { self } else { other }
            }
            #[inline]
            fn absolute(self) -> Self { self.abs() }
            fn sign_of(self) -> Self {
                if self > 0.0 { 1.0 } else if self < 0.0 { -1.0 } else { self }
            }
            #[inline]
            fn nan(self) -> bool { self.is_nan() }
            #[inline]
            fn finite(self) -> bool { self.is_finite() }
            fn integral(self) -> bool { self.is_finite() && $trunc(self) == self }
            #[inline]
            fn negative(self) -> bool { self < 0.0 }
        }
        // A value at or above 2^(mantissa bits) is an integer, so the truncated value
        // converts back to the float type without error, and the comparisons below are exact.
        // They are false for NaN, which truncates to 0.
        impl Float for $ty {
            #[inline]
            fn to_f64(self) -> f64 { self.into() }
            #[inline]
            fn trunc_i32(self) -> i32 { self as i32 }
            fn floor_i32(self) -> i32 {
                let whole = self as i32;
                if whole as $ty > self { whole.saturating_sub(1) } else { whole }
            }
            fn ceil_i32(self) -> i32 {
                let whole = self as i32;
                if (whole as $ty) < self { whole.saturating_add(1) } else { whole }
            }
            fn round_i32(self) -> i32 {
                let whole = self.floor_i32();
                if self - whole as $ty >= 0.5 { whole.saturating_add(1) } else { whole }
            }
        }
    )* };
}
float! {
    f32, libm::truncf;
    f64, libm::trunc;
}

/// Truncation toward zero; saturates, NaN gives 0.
#[inline]
pub fn trunc_to_int<T: Float>(value: T) -> i32 {
    value.trunc_i32()
}

/// Rounding toward negative infinity; saturates, NaN gives 0.
#[inline]
pub fn floor_to_int<T: Float>(value: T) -> i32 {
    value.floor_i32()
}

/// Rounding toward positive infinity; saturates, NaN gives 0.
#[inline]
pub fn ceil_to_int<T: Float>(value: T) -> i32 {
    value.ceil_i32()
}

/// `Math.round`: to the nearest integer, a half toward positive infinity; saturates, NaN gives 0.
#[inline]
pub fn round_to_int<T: Float>(value: T) -> i32 {
    value.round_i32()
}

/// An integer of any type as an operand of the operations that take positions, counts and
/// lengths: a value outside `i32` becomes the nearest `i32`.
#[inline]
pub fn to_i32<T: Int>(value: T) -> i32 {
    let (magnitude, negative) = value.magnitude();
    let limited = i32::try_from(magnitude);
    if negative {
        limited.map_or(i32::MIN, i32::wrapping_neg)
    } else {
        limited.unwrap_or(i32::MAX)
    }
}

/// Truncating division. A zero divisor gives 0, and the minimum divided by -1 wraps to itself.
#[inline]
pub fn idiv<T: Int>(value: T, divisor: T) -> T {
    value.divide(divisor)
}

/// Remainder of [`idiv`], with the sign of `value`. A zero divisor gives 0.
#[inline]
pub fn imod<T: Int>(value: T, divisor: T) -> T {
    value.remainder(divisor)
}

/// `Math.min`: NaN when an operand is NaN; -0 is less than 0.
#[inline]
pub fn min<T: Number>(a: T, b: T) -> T {
    a.minimum(b)
}

/// `Math.max`: NaN when an operand is NaN; 0 is greater than -0.
#[inline]
pub fn max<T: Number>(a: T, b: T) -> T {
    a.maximum(b)
}

/// The magnitude; the minimum of a signed integer type wraps to itself.
#[inline]
pub fn abs<T: Number>(value: T) -> T {
    value.absolute()
}

/// `min(max(value, lower), upper)`: `upper` wins when the bounds cross.
#[inline]
pub fn clamp<T: Number>(value: T, lower: T, upper: T) -> T {
    value.maximum(lower).minimum(upper)
}

/// `Math.sign`: -1, 0 or 1; a float zero keeps its sign and NaN gives NaN.
#[inline]
pub fn sign<T: Number>(value: T) -> T {
    value.sign_of()
}

/// `Number.isNaN`; false for an integer.
#[inline]
pub fn is_nan<T: Number>(value: T) -> bool {
    value.nan()
}

/// `Number.isFinite`; true for an integer.
#[inline]
pub fn is_finite<T: Number>(value: T) -> bool {
    value.finite()
}

/// `Number.isInteger`; true for an integer and for a float without a fraction.
#[inline]
pub fn is_integer<T: Number>(value: T) -> bool {
    value.integral()
}
