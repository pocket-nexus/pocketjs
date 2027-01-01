//! `math.*`: the functions of JavaScript's `Math` over `f32` and `f64`, computed by `libm`.
//!
//! `floor`, `ceil`, `round`, `trunc` and `sqrt` are exact: the result is the one
//! ECMAScript defines. ECMAScript leaves the last digits of the other functions to the
//! engine, so the last digits of a printed result can differ from the guest's. On the test
//! grid and random operands the results here and those of JavaScriptCore are at most one
//! representable value apart, three for `tan`. The exception is **`pow` with an integer
//! exponent of up to 1000**: JavaScriptCore multiplies repeatedly and accumulates the
//! rounding errors, and the results are tens of representable values apart. Special values
//! (NaN, infinities, signed zeros, domain errors) are those of ECMAScript.
//!
//! An `f32` operation runs in single precision and has its own code. A program that uses
//! one function at both widths links both.
//!
//! `Math.imul` is `i32::wrapping_mul` and has no function.

use crate::num::Float;

/// The float types with the elementary functions.
pub trait Real: Float {
    fn floor(self) -> Self;
    fn ceil(self) -> Self;
    fn round(self) -> Self;
    fn trunc(self) -> Self;
    fn sqrt(self) -> Self;
    fn cbrt(self) -> Self;
    fn sin(self) -> Self;
    fn cos(self) -> Self;
    fn tan(self) -> Self;
    fn asin(self) -> Self;
    fn acos(self) -> Self;
    fn atan(self) -> Self;
    fn atan2(self, x: Self) -> Self;
    fn exp(self) -> Self;
    fn log(self) -> Self;
    fn log2(self) -> Self;
    fn log10(self) -> Self;
    fn pow(self, exponent: Self) -> Self;
    fn hypot(self, other: Self) -> Self;
}

macro_rules! real {
    ($ty:ty, $floor:ident, $pow:ident, { $($name:ident = $unary:ident,)* }, { $($name2:ident = $binary:ident,)* }) => {
        impl Real for $ty {
            $(#[inline] fn $name(self) -> Self { libm::$unary(self) })*
            $(#[inline] fn $name2(self, other: Self) -> Self { libm::$binary(self, other) })*
            fn round(self) -> Self {
                // `floor(x + 0.5)` is wrong where the addition rounds up to an integer, so the
                // fraction is compared first. The sign is kept: a value in [-0.5, -0] gives -0.
                let whole = libm::$floor(self);
                let rounded = if self - whole >= 0.5 { whole + 1.0 } else { whole };
                rounded.copysign(self)
            }
            fn pow(self, exponent: Self) -> Self {
                // C's pow gives 1 for these operands.
                let one = self.abs() == 1.0;
                if exponent.is_nan() || (one && exponent.is_infinite()) { Self::NAN } else { libm::$pow(self, exponent) }
            }
        }
    };
}
real!(f32, floorf, powf, {
    floor = floorf, ceil = ceilf, trunc = truncf, sqrt = sqrtf, cbrt = cbrtf, sin = sinf, cos = cosf, tan = tanf,
    asin = asinf, acos = acosf, atan = atanf, exp = expf, log = logf, log2 = log2f, log10 = log10f,
}, { atan2 = atan2f, hypot = hypotf, });
real!(f64, floor, pow, {
    floor = floor, ceil = ceil, trunc = trunc, sqrt = sqrt, cbrt = cbrt, sin = sin, cos = cos, tan = tan,
    asin = asin, acos = acos, atan = atan, exp = exp, log = log, log2 = log2, log10 = log10,
}, { atan2 = atan2, hypot = hypot, });

macro_rules! unary {
    ($($(#[$doc:meta])* $name:ident)*) => { $(
        $(#[$doc])*
        #[inline]
        pub fn $name<T: Real>(x: T) -> T { Real::$name(x) }
    )* };
}
unary! {
    /// `Math.floor`.
    floor
    /// `Math.ceil`.
    ceil
    /// `Math.round`: to the nearest integer, a half toward positive infinity.
    round
    /// `Math.trunc`.
    trunc
    /// `Math.sqrt`, correctly rounded.
    sqrt
    /// `Math.cbrt`.
    cbrt
    /// `Math.sin`.
    sin
    /// `Math.cos`.
    cos
    /// `Math.tan`.
    tan
    /// `Math.asin`.
    asin
    /// `Math.acos`.
    acos
    /// `Math.atan`.
    atan
    /// `Math.exp`.
    exp
    /// `Math.log`, the natural logarithm.
    log
    /// `Math.log2`.
    log2
    /// `Math.log10`.
    log10
}

/// `Math.atan2(y, x)`.
#[inline]
pub fn atan2<T: Real>(y: T, x: T) -> T {
    y.atan2(x)
}

/// `Math.pow(base, exponent)` and `base ** exponent`. NaN for a NaN exponent and for a base
/// of magnitude 1 with an infinite exponent, where C's `pow` gives 1.
#[inline]
pub fn pow<T: Real>(base: T, exponent: T) -> T {
    base.pow(exponent)
}

/// `Math.hypot(a, b)`: infinite when an operand is infinite, also if the other is NaN.
#[inline]
pub fn hypot<T: Real>(a: T, b: T) -> T {
    a.hypot(b)
}
