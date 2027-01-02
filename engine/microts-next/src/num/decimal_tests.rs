//! The work of the decimal parser, in turns of its loops: one turn reads a digit or changes a word
//! of an integer. The turns are equal on every target, and a turn takes 4 to 15 instructions on a
//! Cortex-M4. The values are compared with the guest in `tests/json_guest`.

extern crate std;
use core::cell::Cell;
use std::{format, string::String, vec::Vec};

use super::{Literal, POWERS};

std::thread_local! {
    pub static TURNS: Cell<u32> = const { Cell::new(0) };
}

fn literal(text: &str) -> Literal<'_> {
    let (literal, used) = Literal::prefix(text.as_bytes()).expect("a literal");
    assert_eq!(used, text.len());
    literal
}

/// The turns that reading a double takes. The result is that of `core`.
fn double(text: &str) -> u32 {
    TURNS.set(0);
    let value = literal(text).value();
    assert_eq!(
        value.to_bits(),
        text.parse::<f64>().expect("a literal").to_bits(),
        "{text}"
    );
    TURNS.get()
}

fn whole(text: &str) -> u32 {
    TURNS.set(0);
    let value = literal(text).whole();
    let double: f64 = text.parse().expect("a literal");
    let fits = double % 1.0 == 0.0 && double <= 9_007_199_254_740_992.0;
    assert_eq!(value, fits.then_some(double as u64), "{text}");
    TURNS.get()
}

/// Every exponent. The product leaves 11 bits below the mantissa, so about 2 of 1000 values are so
/// close to a halfway point that they are compared with it; 10^23 is one.
#[test]
fn up_to_19_digits_take_a_fixed_number_of_turns() {
    let mut compared = Vec::new();
    for count in 1..=19 {
        for exponent in -345..=310 {
            let text = format!("{}e{exponent}", &"1234567891234567891"[..count]);
            let turns = double(&text);
            // 3 * 4 words by the small power, 4 for the shift, 4 * 5 for the product.
            if turns > count as u32 + 36 {
                assert!(turns <= 700, "{text}: {turns}");
                compared.push(text);
            }
        }
    }
    assert!(compared.len() <= 40, "{compared:?}");
    assert!(compared.iter().any(|text| text == "1e23"));
}

/// The digits of `(2 * mantissa + 1) * 2^two`, a halfway point for a negative `two`.
fn halfway(mantissa: u64, two: u32) -> String {
    let mut words = Vec::from([(2 * mantissa + 1) as u32, ((2 * mantissa + 1) >> 32) as u32]);
    words.resize(90, 0);
    let mut used = 2;
    super::scale(&mut words, &mut used, two);
    let mut digits = Vec::new();
    while words.iter().any(|word| *word != 0) {
        let rest = words.iter_mut().rev().fold(0u64, |rest, word| {
            let value = rest << 32 | u64::from(*word);
            *word = (value / 10) as u32;
            value % 10
        });
        digits.push(char::from(b'0' + rest as u8));
    }
    digits.iter().rev().collect()
}

/// The longest comparisons: halfway points of each exponent, in all their digits, cut to fewer,
/// and followed by more.
#[test]
fn a_comparison_takes_turns_by_the_number_of_digits() {
    let mut most = [0; 2];
    for two in (20..=1075).step_by(5).chain([1074, 1075]) {
        // A subnormal at the end of the range has few bits.
        let digits = halfway(
            if two > 1070 {
                1 << 51 | 1
            } else {
                1 << 52 | 0x5555_5555
            },
            two,
        );
        for count in [17, 18, 19, 20, 25, 40, 80, 160, 320, 640, digits.len()] {
            let Some(cut) = digits.get(..count) else {
                continue;
            };
            let exponent = digits.len() as i32 - count as i32 - two as i32;
            for text in [
                format!("{cut}e{exponent}"),
                format!("{cut}{}1e{}", "0".repeat(20), exponent - 21),
            ] {
                let turns = double(&text);
                let digits = text.find('e').unwrap_or(0) as u32;
                // Each group of 9 digits and each power of 5^13 passes over the words so far.
                let passes = digits.div_ceil(9) + two.div_ceil(13);
                let words = (digits * 10 / 3 / 32 + two * 7 / 3 / 32) / 2 + 3;
                assert!(
                    turns <= 4 * digits + passes * words + 250,
                    "{two} {count}: {turns}"
                );
                most[usize::from(digits > 30)] = most[usize::from(digits > 30)].max(turns);
            }
        }
    }
    assert!(most[0] <= 1_600 && most[1] <= 11_000, "{most:?}");
}

#[test]
fn digits_after_the_768th_take_one_turn_each_at_most() {
    let long = halfway((1 << 53) - 1, 1074);
    assert_eq!(long.len(), 767);
    let base = double(&format!("{long}e-1074"));
    for more in [1, 100, 10_000] {
        let text = format!("{long}{}1e-{}", "0".repeat(more), 1075 + more);
        assert!(double(&text) <= base + 1_500, "{more}");
    }
}

#[test]
fn a_whole_number_takes_a_comparison_at_most() {
    for (text, limit) in [
        ("0", 1),
        ("4711", 4),
        ("1e2", 3),
        ("1e999999999", 17),
        ("9007199254740993", 16),
        ("21.375", 250),
        ("0.5", 250),
        ("4503599627370495.5", 300),
        ("4503599627370496.5", 300),
        ("4503599627370497.5", 300),
        (
            "0.999999999999999944488848768742172978818416595458984375",
            500,
        ),
        (
            "0.99999999999999994448884876874217297881841659545898437",
            500,
        ),
        ("2.4703282292062327208e-324", 2_000),
        ("1e-323", 2_000),
        ("1e-999999999", 2),
        ("0.99999999999999999999", 300),
    ] {
        let turns = whole(text);
        assert!(turns <= limit, "{text}: {turns}");
    }
}

/// A power is at most one unit below the exact one: times its inverse it is just below a power
/// of two.
#[test]
fn a_power_and_its_inverse_give_a_power_of_two() {
    // The first two entries have no inverse in the table.
    for (power, inverse) in POWERS.iter().skip(2).zip(POWERS.iter().skip(2).rev()) {
        let [high, low] = super::product(power, inverse);
        let product = u128::from(high) << 64 | u128::from(low);
        let below = |exact: u128| product.abs_diff(exact) <= 4;
        assert!(below(1 << 126) || below(1 << 127), "{power:x?}");
    }
}
