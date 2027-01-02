//! Digits of numbers.

use alloc::string::String;

/// Appends ASCII bytes.
fn push_ascii<'a>(out: &mut String, bytes: impl Iterator<Item = &'a u8>) {
    for byte in bytes {
        out.push(char::from(*byte));
    }
}

/// Appends a decimal integer. 32-bit targets divide 32-bit integers in hardware and 64-bit
/// integers in a library call, so the two widths have separate loops.
pub(super) fn write_u32(out: &mut String, mut magnitude: u32, negative: bool) {
    if negative {
        out.push('-');
    }
    let mut digits = [0u8; 10];
    let mut start = digits.len();
    for slot in digits.iter_mut().rev() {
        *slot = b'0' + (magnitude % 10) as u8;
        magnitude /= 10;
        start -= 1;
        if magnitude == 0 {
            break;
        }
    }
    push_ascii(out, digits.iter().skip(start));
}

pub(super) fn write_u64(out: &mut String, mut magnitude: u64, negative: bool) {
    if let Ok(small) = u32::try_from(magnitude) {
        return write_u32(out, small, negative);
    }
    if negative {
        out.push('-');
    }
    let mut digits = [0u8; 20];
    let mut start = digits.len();
    for slot in digits.iter_mut().rev() {
        *slot = b'0' + (magnitude % 10) as u8;
        magnitude /= 10;
        start -= 1;
        if magnitude == 0 {
            break;
        }
    }
    push_ascii(out, digits.iter().skip(start));
}

/// `value.toString(radix)` of an integer: lower-case digits after a `-` for a negative value.
///
/// # Panics
///
/// For a radix outside 2..=36, in every build: JavaScript throws a `RangeError`.
pub fn from_int_radix<T: crate::num::Int>(value: T, radix: i32) -> String {
    let (magnitude, negative) = value.magnitude();
    radix_digits(magnitude, negative, radix)
}

fn radix_digits(mut magnitude: u64, negative: bool, radix: i32) -> String {
    let radix = match radix {
        2..=36 => radix as u32,
        _ => crate::trap::throw("toString() radix must be between 2 and 36"),
    };
    // 64 binary digits and a sign.
    let mut digits = [0u8; 65];
    let mut start = digits.len();
    let mut push = |digit: u8| {
        start -= 1;
        digits[start] = digit;
    };
    let digit = |value: u32| match value as u8 {
        value @ 0..=9 => b'0' + value,
        value => b'a' - 10 + value,
    };
    // The quotient is divided in 64 bits only while it does not fit 32.
    let mut low = loop {
        match u32::try_from(magnitude) {
            Ok(low) => break low,
            Err(_) => {
                push(digit((magnitude % u64::from(radix)) as u32));
                magnitude /= u64::from(radix);
            }
        }
    };
    loop {
        push(digit(low % radix));
        low /= radix;
        if low == 0 {
            break;
        }
    }
    if negative {
        push(b'-');
    }
    let mut out = String::with_capacity(digits.len() - start);
    push_ascii(&mut out, digits.iter().skip(start));
    out
}

/// Words of the fixed-point number in [`to_fixed`]: 34 words of fraction hold every bit of
/// a double down to 2^-1074, and 3 words of integer hold values below 1e21 < 2^70.
const FRACTION_WORDS: usize = 34;
const INTEGER_WORDS: usize = 3;
/// Three groups of nine digits hold a 96-bit quotient below 1e27.
const INTEGER_DIGITS: usize = 27;

/// `Number.prototype.toFixed`: the decimal expansion of the exact binary value, rounded to
/// `digits` fraction digits with a half away from zero, so `to_fixed(1.005, 2)` is `1.00`.
/// A magnitude of 1e21 or more, an infinity and NaN print as `String(value)`.
///
/// The expansion is computed by exact multi-word arithmetic. `ryu_js::format_to_fixed`
/// gives the same text from tables; a program that calls it is 12 KB larger on thumbv8m.
///
/// # Panics
///
/// For `digits` outside 0..=100, in every build: JavaScript throws a `RangeError`.
pub fn to_fixed<T: crate::num::Float>(value: T, digits: i32) -> String {
    match digits {
        0..=100 => fixed(value.to_f64(), digits as usize),
        _ => crate::trap::throw("toFixed() digits must be between 0 and 100"),
    }
}

fn fixed(value: f64, digits: usize) -> String {
    if value.is_nan() || value.abs() >= 1e21 {
        return String::from(ryu_js::Buffer::new().format(value));
    }
    let mut words = fixed_point(value.abs());
    let (fraction, integer) = words.split_at_mut(FRACTION_WORDS);

    let mut text = [b'0'; INTEGER_DIGITS + 100];
    let (whole, decimals) = text.split_at_mut(INTEGER_DIGITS);
    for group in whole.rchunks_mut(9) {
        write_group(group, divide(integer, 1_000_000_000));
    }
    let decimals = &mut decimals[..digits];
    for group in decimals.chunks_mut(9) {
        let scale = 10u32.pow(group.len() as u32);
        write_group(group, multiply(fraction, scale));
    }
    // What is left of the fraction is the discarded part; its top bit is one half.
    let text = &mut text[..INTEGER_DIGITS + digits];
    if fraction.last().is_some_and(|word| word >> 31 == 1) {
        for digit in text.iter_mut().rev() {
            if *digit != b'9' {
                *digit += 1;
                break;
            }
            *digit = b'0';
        }
    }

    let (whole, decimals) = text.split_at(INTEGER_DIGITS);
    let zeros = whole
        .iter()
        .take(INTEGER_DIGITS - 1)
        .take_while(|digit| **digit == b'0')
        .count();
    let mut out = String::with_capacity(INTEGER_DIGITS - zeros + digits + 2);
    if value < 0.0 {
        out.push('-');
    }
    push_ascii(&mut out, whole.iter().skip(zeros));
    if digits > 0 {
        out.push('.');
        push_ascii(&mut out, decimals.iter());
    }
    out
}

/// The value as little-endian words with the binary point after `FRACTION_WORDS` words.
/// `value` is in 0..1e21.
fn fixed_point(value: f64) -> [u32; FRACTION_WORDS + INTEGER_WORDS] {
    let bits = value.to_bits();
    let exponent = (bits >> 52) as usize;
    let fraction = bits & ((1 << 52) - 1);
    // A subnormal has the exponent of the smallest normal and no implicit bit.
    let mantissa = if exponent == 0 {
        fraction
    } else {
        fraction | 1 << 52
    };
    // Bit 0 of the mantissa weighs 2^(max(exponent, 1) - 1075).
    let position = FRACTION_WORDS * 32 + exponent.max(1) - 1075;
    let mut shifted = u128::from(mantissa) << (position % 32);
    let mut words = [0; FRACTION_WORDS + INTEGER_WORDS];
    for word in words.iter_mut().skip(position / 32).take(3) {
        *word = shifted as u32;
        shifted >>= 32;
    }
    words
}

/// Divides a little-endian integer in place and returns the remainder.
fn divide(words: &mut [u32], divisor: u32) -> u32 {
    let mut remainder = 0u64;
    for word in words.iter_mut().rev() {
        let value = remainder << 32 | u64::from(*word);
        *word = (value / u64::from(divisor)) as u32;
        remainder = value % u64::from(divisor);
    }
    remainder as u32
}

/// Multiplies a little-endian integer in place and returns the word carried out.
fn multiply(words: &mut [u32], factor: u32) -> u32 {
    let mut carry = 0u64;
    for word in words {
        carry += u64::from(*word) * u64::from(factor);
        *word = carry as u32;
        carry >>= 32;
    }
    carry as u32
}

/// Writes `value` with leading zeros over the whole group.
fn write_group(group: &mut [u8], mut value: u32) {
    for slot in group.iter_mut().rev() {
        *slot = b'0' + (value % 10) as u8;
        value /= 10;
    }
}
