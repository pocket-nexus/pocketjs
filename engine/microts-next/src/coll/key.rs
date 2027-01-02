//! Key types, and the keys of an object.

use alloc::string::String;
use core::cmp::Ordering;

use crate::num::Int;

/// A key as a table stores it.
///
/// Two keys are one key of `Map` and `Set` under SameValueZero: NaN equals NaN, and -0 equals
/// 0. The stored key is the one a loop over the table sees, which for -0 is 0.
///
/// The order is an implementation of the search and is not observable, except that
/// [`PropertyKey`] states a part of it.
pub trait Key: Sized {
    /// The form in which an operation takes a key: `&str` for `String`, the type itself for a
    /// scalar, and the option of the lent key for an optional key. A search of a table of
    /// `Option<String>` keys takes an `Option<&str>` and allocates nothing.
    type Lent<'a>: Copy
    where
        Self: 'a;

    /// The stored form of a lent key. This is the one place where a table copies a key that it
    /// does not hold.
    fn store(lent: Self::Lent<'_>) -> Self;

    /// The stored form of a key the caller owns: equal to `store` of the lent key. A type with
    /// storage of its own moves it.
    #[inline]
    fn adopt(self) -> Self {
        Self::store(self.lend())
    }

    /// The key as an argument of an operation.
    fn lend(&self) -> Self::Lent<'_>;

    /// The comparison of a stored key (on the left) with `lent`: a total order in which equal
    /// means the same key.
    fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering;
}

/// The shorter string first, then by bytes. The length decides most steps of a search without
/// a read of the text.
impl Key for String {
    type Lent<'a> = &'a str;

    #[inline]
    fn store(lent: &str) -> Self {
        Self::from(lent)
    }
    #[inline]
    fn adopt(self) -> Self {
        self
    }
    #[inline]
    fn lend(&self) -> &str {
        self
    }
    #[inline]
    fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering {
        move |stored| {
            stored
                .len()
                .cmp(&lent.len())
                .then_with(|| stored.as_bytes().cmp(lent.as_bytes()))
        }
    }
}

macro_rules! scalar {
    ($($ty:ty)*) => { $(
        impl Key for $ty {
            type Lent<'a> = Self;

            #[inline]
            fn store(lent: Self) -> Self { lent }
            #[inline]
            fn lend(&self) -> Self { *self }
            #[inline]
            fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering {
                move |stored| stored.cmp(&lent)
            }
        }
    )* };
}
scalar!(bool i8 i16 i32 i64 u8 u16 u32 u64);

/// A stored float has one bit pattern for zero and one for NaN, so that equality of the bits is
/// SameValueZero. The order is that of the bits as an unsigned integer, which for values that
/// are not negative is the numeric order. No step needs a float operation, which a target
/// without a unit for the type would compute in a library call.
macro_rules! float {
    ($($ty:ty, $bits:ty;)*) => { $(
        impl Key for $ty {
            type Lent<'a> = Self;

            fn store(lent: Self) -> Self {
                let magnitude = lent.to_bits() << 1;
                if magnitude == 0 {
                    0.0
                } else if magnitude > <$ty>::INFINITY.to_bits() << 1 {
                    <$ty>::NAN
                } else {
                    lent
                }
            }
            #[inline]
            fn lend(&self) -> Self { *self }
            #[inline]
            fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering {
                let lent: $bits = Self::store(lent).to_bits();
                move |stored| stored.to_bits().cmp(&lent)
            }
        }
    )* };
}
float! {
    f32, u32;
    f64, u64;
}

/// A key or an absence, which is a key like any other: `Map<string | undefined, V>`. With both
/// absences the key is an `Option<Option<K>>`. The absence is the least key.
impl<K: Key> Key for Option<K> {
    type Lent<'a>
        = Option<K::Lent<'a>>
    where
        Self: 'a;

    #[inline]
    fn store(lent: Self::Lent<'_>) -> Self {
        lent.map(K::store)
    }
    #[inline]
    fn adopt(self) -> Self {
        self.map(K::adopt)
    }
    #[inline]
    fn lend(&self) -> Self::Lent<'_> {
        self.as_ref().map(K::lend)
    }
    #[inline]
    fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering {
        let compare = lent.map(K::probe);
        move |stored| match (stored, &compare) {
            (Some(stored), Some(compare)) => compare(stored),
            (stored, compare) => stored.is_some().cmp(&compare.is_some()),
        }
    }
}

/// A numeric key type that does not hold every number.
pub trait NarrowKey: Key {
    /// The key equal to `value`; `None` when the type has none, and then no table of this key
    /// type contains `value`. A lookup compares its argument with the keys and does not store
    /// it: 0.5 is absent from a table of `i32` keys, and 300 from one of `u8` keys.
    fn exact(value: f64) -> Option<Self>;
}

macro_rules! narrow {
    ($($ty:ty)*) => { $(
        impl NarrowKey for $ty {
            fn exact(value: f64) -> Option<Self> {
                // The conversion truncates and saturates. A result that converts back to the
                // argument is equal to it: every value of the type has an exact double.
                let key = value as Self;
                (f64::from(key) == value || (value.is_nan() && f64::from(key).is_nan())).then_some(key)
            }
        }
    )* };
}
narrow!(i8 i16 i32 u8 u16 u32 f32);

/// The greatest value of a 64-bit type has no exact double, so a conversion gives it only for an
/// argument beyond the type. Every other result converts back to the argument when the argument
/// is a whole number of the type, and otherwise to another number.
macro_rules! narrow_wide {
    ($($ty:ty)*) => { $(
        impl NarrowKey for $ty {
            fn exact(value: f64) -> Option<Self> {
                let key = value as Self;
                (key as f64 == value && key != Self::MAX).then_some(key)
            }
        }
    )* };
}
narrow_wide!(i64 u64);

/// The key type of a record: `String`, or a number type for `Record<number, T>`.
///
/// JavaScript names a property by a string. Two numbers are one property when their texts are
/// equal, which is SameValueZero, so a record of number keys finds its entries by [`Key`].
///
/// `f32` is the key type for a key declared `f32`, whose text is the shortest one that reads back
/// as the same single. A `number` that the program stores as a single has the text of its
/// double: the key type of its record is `f64`.
///
/// An *array index* is an integer in `0..=4294967294` in its canonical text. The enumeration
/// of an object lists the array indices first. **The order of [`Key::probe`] restricted to
/// array indices is ascending**: [`Keys::property_order`](super::Keys::property_order) uses it.
pub trait PropertyKey: Key {
    /// The name of the property is an array index.
    fn is_array_index(&self) -> bool;

    /// The name of the property.
    fn name(&self) -> String;
}

impl PropertyKey for String {
    fn is_array_index(&self) -> bool {
        let digits = self.as_bytes();
        if digits.len() > 10 || (digits.len() > 1 && digits.first() == Some(&b'0')) {
            return false;
        }
        let value = digits.iter().try_fold(0u64, |value, byte| {
            let digit = byte.wrapping_sub(b'0');
            (digit < 10).then(|| value * 10 + u64::from(digit))
        });
        !digits.is_empty() && value.is_some_and(|value| value < u64::from(u32::MAX))
    }
    #[inline]
    fn name(&self) -> String {
        self.clone()
    }
}

macro_rules! number_property {
    ($($ty:ty: $value:ident => $index:expr;)*) => { $(
        impl PropertyKey for $ty {
            #[inline]
            fn is_array_index(&self) -> bool {
                let $value = *self;
                $index
            }
            fn name(&self) -> String {
                String::from(property_name(*self).as_str())
            }
        }
    )* };
}
number_property! {
    i8: x => x >= 0;
    i16: x => x >= 0;
    i32: x => x >= 0;
    i64: x => (0..i64::from(u32::MAX)).contains(&x);
    u8: _x => true;
    u16: _x => true;
    u32: x => x != u32::MAX;
    u64: x => x < u64::from(u32::MAX);
    f32: x => x < 4_294_967_296.0 && (x as u32) as f32 == x;
    f64: x => f64::from(x as u32) == x && x as u32 != u32::MAX;
}

/// The name of the property `o[value]` of a number: the text of `String(value)`, without an
/// allocation. The name of -0 is `0`.
///
/// The name of an `f32` is its text by [`JsDisplay`](crate::text::JsDisplay), so that `o[x]` and
/// ``o[`${x}`]`` are one property. A `number` that the program stores as a single is converted to
/// `f64` first, as for its text.
#[inline]
pub fn property_name<N: PropertyNumber>(value: N) -> PropertyName {
    value.property_name()
}

/// Room for the longest text of a double, `-1.2345678901234567e-100`.
pub type PropertyName = heapless::String<25>;

/// The argument types of [`property_name`].
pub trait PropertyNumber: Copy {
    /// The text of `String(self)`: see [`property_name`].
    fn property_name(self) -> PropertyName;
}

macro_rules! float_property {
    ($($ty:ty)*) => { $(
        impl PropertyNumber for $ty {
            fn property_name(self) -> PropertyName {
                name_of(ryu_js::Buffer::new().format(self))
            }
        }
    )* };
}
float_property!(f32 f64);

macro_rules! integer_property {
    ($($ty:ty)*) => { $(
        impl PropertyNumber for $ty {
            fn property_name(self) -> PropertyName {
                let (magnitude, negative) = self.magnitude();
                integer_name(magnitude, negative)
            }
        }
    )* };
}
integer_property!(i8 i16 i32 i64 u8 u16 u32 u64);

fn integer_name(mut magnitude: u64, negative: bool) -> PropertyName {
    // 20 digits and a sign.
    let mut text = [b'-'; 21];
    let mut start = text.len();
    loop {
        // A target of 32 bits divides 64-bit integers in a library call.
        let digit = match u32::try_from(magnitude) {
            Ok(small) => {
                magnitude = u64::from(small / 10);
                small % 10
            }
            Err(_) => {
                let digit = (magnitude % 10) as u32;
                magnitude /= 10;
                digit
            }
        };
        start -= 1;
        text[start] = b'0' + digit as u8;
        if magnitude == 0 {
            break;
        }
    }
    start -= usize::from(negative);
    name_of(core::str::from_utf8(&text[start..]).unwrap_or(""))
}

/// No text of a number is longer than the buffer.
fn name_of(text: &str) -> PropertyName {
    PropertyName::try_from(text).unwrap_or_default()
}
