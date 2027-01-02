//! Numbers as text.

use super::owned::Text;
use super::parts::{Part, Sink, Size};
use crate::num::{Float, Int};
use crate::text;
use crate::trap::throw;

/// The text of one number, at the end of a buffer of `N` bytes on the stack.
#[derive(Clone, Copy)]
pub struct Digits<const N: usize> {
    bytes: [u8; N],
    from: u8,
}

/// The text of an integer of up to 32 bits: ten digits and a sign.
pub type Short = Digits<11>;
/// The text of any number. The longest one of a double is `-1.2345678901234567e-100`.
pub type Long = Digits<25>;

impl<const N: usize> Digits<N> {
    /// The text, whose bytes are all below 0x80.
    #[inline]
    pub(super) fn bytes(&self) -> &[u8] {
        self.bytes.get(usize::from(self.from)..).unwrap_or(&[])
    }

    /// A minus sign in every place, in front of no digit.
    const START: Self = Digits {
        bytes: [b'-'; N],
        from: N as u8,
    };

    /// Writes the digits of `value` in front of those written before, and the sign.
    #[inline]
    fn finish(&mut self, mut value: u32, negative: bool) {
        for slot in self.bytes.iter_mut().rev().skip(N - usize::from(self.from)) {
            *slot = b'0' + (value % 10) as u8;
            value /= 10;
            self.from -= 1;
            if value == 0 {
                break;
            }
        }
        self.from -= u8::from(negative);
    }
}

impl Short {
    #[inline(never)]
    fn integer(magnitude: u32, negative: bool) -> Self {
        let mut out = Self::START;
        out.finish(magnitude, negative);
        out
    }
}

impl Long {
    #[inline(never)]
    fn integer(mut magnitude: u64, negative: bool) -> Self {
        let mut out = Self::START;
        // A target of 32 bits divides 64-bit integers in a library call, so the quotient is
        // divided there only while it does not fit 32 bits.
        let mut slots = out.bytes.iter_mut().rev();
        let low = loop {
            match u32::try_from(magnitude) {
                Ok(low) => break low,
                Err(_) => {
                    if let Some(slot) = slots.next() {
                        *slot = b'0' + (magnitude % 10) as u8;
                    }
                    magnitude /= 10;
                    out.from -= 1;
                }
            }
        };
        out.finish(low, negative);
        out
    }

    /// The text that the printer of shortest digits has written.
    #[inline(never)]
    fn shortest(text: &str) -> Self {
        let mut bytes = [0; 25];
        for (slot, byte) in bytes.iter_mut().rev().zip(text.bytes().rev()) {
            *slot = byte;
        }
        Digits {
            bytes,
            from: 25usize.saturating_sub(text.len()) as u8,
        }
    }
}

macro_rules! short {
    ($($ty:ty)*) => { $(
        impl From<$ty> for Short {
            #[inline]
            fn from(value: $ty) -> Self {
                #[allow(unused_comparisons, reason = "the macro covers unsigned types")]
                let negative = value < 0;
                // The negation is modular: the magnitude of the minimum fits the unsigned type.
                let bits = value as u32;
                Short::integer(if negative { bits.wrapping_neg() } else { bits }, negative)
            }
        }
    )* };
}
short!(i8 i16 i32 u8 u16 u32);

macro_rules! long {
    ($($ty:ty)*) => { $(
        impl From<$ty> for Long {
            #[inline]
            fn from(value: $ty) -> Self {
                let (magnitude, negative) = value.magnitude();
                Long::integer(magnitude, negative)
            }
        }
    )* };
}
long!(i64 u64 usize);

/// `String(value)`. A whole number below the limit has the digits of an integer, which take a
/// tenth of the work of the shortest digits; -0 is `0`.
macro_rules! float {
    ($($ty:ty, $limit:expr;)*) => { $(
        impl From<$ty> for Long {
            fn from(value: $ty) -> Self {
                // The conversion saturates and gives 0 for NaN.
                let whole = value as i32;
                if whole.unsigned_abs() < $limit && whole as $ty == value {
                    Long::from(i64::from(whole))
                } else {
                    Long::shortest(ryu_js::Buffer::new().format(value))
                }
            }
        }
    )* };
}
float! {
    // Above, two neighbours are more than one apart, and a shorter text can name the value.
    f32, 1 << 24;
    f64, 1 << 31;
}

impl<const N: usize> Part for Digits<N> {
    #[inline]
    fn size(&self) -> Size {
        Size {
            units: N - usize::from(self.from),
            wide: false,
        }
    }
    #[inline]
    fn write<S: Sink>(&self, out: &mut S) {
        out.digits(self);
    }
}

/// `value.toString(radix)` of an integer: lower-case digits after a `-` for a negative value.
///
/// # Panics
///
/// For a radix outside 2..=36, in every build: JavaScript throws a `RangeError`.
pub fn from_int_radix<T: Int>(value: T, radix: i32) -> Text {
    if !(2..=36).contains(&radix) {
        throw("toString() radix must be between 2 and 36");
    }
    Text::narrow(text::from_int_radix(value, radix))
}

/// `value.toFixed(digits)`: see [`text::to_fixed`].
///
/// # Panics
///
/// For `digits` outside 0..=100, in every build: JavaScript throws a `RangeError`.
pub fn to_fixed<T: Float>(value: T, digits: i32) -> Text {
    if !(0..=100).contains(&digits) {
        throw("toFixed() digits must be between 0 and 100");
    }
    Text::narrow(text::to_fixed(value, digits))
}
