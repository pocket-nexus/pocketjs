//! `parseInt` and `parseFloat`.

use crate::text::borrowed::trim_start;

/// `parseInt(text, radix)`. Radix 0 stands for an absent radix: 16 after a `0x` prefix,
/// else 10. Leading white space and one sign are accepted, and the digits end at the first
/// character that is not a digit of the radix. The result is the double nearest to the
/// number written, for a number of any length; NaN without digits or with a radix outside
/// 2..=36.
pub fn parse_int(text: &str, radix: i32) -> f64 {
    let (negative, mut digits) = sign(trim_start(text));
    let mut base = match radix {
        0 | 16 => 16,
        2..=36 => radix as u32,
        _ => return f64::NAN,
    };
    if base == 16 {
        match digits
            .strip_prefix("0x")
            .or_else(|| digits.strip_prefix("0X"))
        {
            Some(rest) => digits = rest,
            None if radix == 0 => base = 10,
            None => {}
        }
    }
    let mut digits = digits.chars().map_while(|c| c.to_digit(base)).peekable();
    if digits.peek().is_none() {
        return f64::NAN;
    }
    let mut value = 0u64;
    while let Some(&digit) = digits.peek() {
        let next = value
            .checked_mul(base.into())
            .and_then(|v| v.checked_add(digit.into()));
        let Some(next) = next else {
            let wide = wide_integer(value, digits, base);
            return if negative { -wide } else { wide };
        };
        value = next;
        digits.next();
    }
    // The conversion rounds to nearest, ties to even.
    if negative {
        -(value as f64)
    } else {
        value as f64
    }
}

/// 32-bit words of an integer below 2^1056. Every value at or above 2^1024 is infinite as
/// a double.
const WORDS: usize = 33;

/// The double nearest to the integer whose leading digits have the value `head` and whose
/// remaining digits are `rest`.
fn wide_integer(head: u64, rest: impl Iterator<Item = u32>, base: u32) -> f64 {
    let mut words = [0u32; WORDS];
    words[0] = head as u32;
    words[1] = (head >> 32) as u32;
    for digit in rest {
        let mut carry = u64::from(digit);
        for word in &mut words {
            carry += u64::from(*word) * u64::from(base);
            *word = carry as u32;
            carry >>= 32;
        }
        if words[WORDS - 1] != 0 {
            return f64::INFINITY;
        }
    }
    // Horner's rule over the words rounds at every step. Folding the words below the top
    // three into one sticky bit leaves a 96-bit value with the same rounding, and the
    // conversion of that value rounds once.
    let top = words
        .iter()
        .rposition(|word| *word != 0)
        .unwrap_or(0)
        .max(2);
    let sticky = words.iter().take(top - 2).any(|word| *word != 0);
    let high = words.iter().skip(top - 2).take(3).rev();
    let value =
        high.fold(0u128, |value, word| value << 32 | u128::from(*word)) | u128::from(sticky);
    // Multiplication by 2^(32 * words below) is exact, or overflows to infinity.
    (2..top).fold(value as f64, |value, _| value * 4_294_967_296.0)
}

/// `parseFloat(text)`: the longest prefix that is a decimal literal or `Infinity`, after
/// leading white space. NaN without digits.
///
/// The conversion is `core`'s `f64::from_str`, which is correctly rounded for a literal of
/// any length and adds 20 KB of flash on thumbv8m.
pub fn parse_float(text: &str) -> f64 {
    let text = trim_start(text);
    let (negative, unsigned) = sign(text);
    if unsigned.starts_with("Infinity") {
        return if negative {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let bytes = unsigned.as_bytes();
    let run = |from: usize| {
        bytes
            .iter()
            .skip(from)
            .take_while(|b| b.is_ascii_digit())
            .count()
    };
    let whole = run(0);
    let mut end = whole;
    let mut fraction = 0;
    if bytes.get(end) == Some(&b'.') {
        fraction = run(end + 1);
        end += 1 + fraction;
    }
    if whole + fraction == 0 {
        return f64::NAN;
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let signed = usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        let exponent = run(end + 1 + signed);
        if exponent > 0 {
            end += 1 + signed + exponent;
        }
    }
    // The prefix is ASCII and a valid literal of `f64::from_str`, so neither fallback is taken.
    let value: f64 = unsigned
        .get(..end)
        .and_then(|literal| literal.parse().ok())
        .unwrap_or(f64::NAN);
    if negative { -value } else { value }
}

/// Splits off one leading sign; true for `-`.
fn sign(text: &str) -> (bool, &str) {
    match text.as_bytes().first() {
        Some(b'-') => (true, &text[1..]),
        Some(b'+') => (false, &text[1..]),
        _ => (false, text),
    }
}
