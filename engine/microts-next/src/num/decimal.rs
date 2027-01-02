//! Decimal literals: the nearest double, and whole numbers without any arithmetic on doubles.
//!
//! [`Literal::value`] multiplies the first 19 digits by a power of ten of 128 bits. The product
//! has a known error bound. When the bound covers the point halfway between two doubles,
//! [`Literal::order`] compares the literal with that point exactly, in integers of
//! [`WORDS`] words on the stack.

use core::cmp::Ordering;

/// Counts the turns of the loops of this module, for the tests that bound its work.
#[cfg(not(test))]
macro_rules! turn {
    () => {};
}
#[cfg(test)]
macro_rules! turn {
    () => {
        work::TURNS.with(|turns| turns.set(turns.get() + 1))
    };
}

/// A decimal literal without its sign: the value is `digits * 10^exponent`.
///
/// The literal has fewer than 2^31 characters.
#[derive(Clone, Copy)]
pub(crate) struct Literal<'a> {
    /// At least one digit and at most one point, which may be the first or the last byte.
    digits: &'a [u8],
    exponent: i32,
}

/// The digits that decide the rounding. A point halfway between two doubles has at most 767
/// significant digits, so it lies between no two numbers that agree in 768.
const SIGNIFICANT: u32 = 768;
/// 32-bit words of an operand of [`Literal::order`]: 768 digits have 2552 bits.
const WORDS: usize = 81;

/// The largest whole number a declared 64-bit integer holds. The doubles hold every whole
/// number up to it.
const LARGEST_WHOLE: u64 = 1 << 53;

impl<'a> Literal<'a> {
    /// The longest prefix of `text` that is a decimal literal without a sign, and its length:
    /// digits with an optional point, and an exponent when it has digits. `None` without a
    /// digit before the exponent.
    pub fn prefix(text: &'a [u8]) -> Option<(Self, usize)> {
        let run = |from: usize| {
            let rest = text.get(from..).unwrap_or(&[]);
            from + rest.iter().take_while(|b| b.is_ascii_digit()).count()
        };
        let whole = run(0);
        let mut end = whole;
        if text.get(end) == Some(&b'.') {
            end = run(end + 1);
        }
        let digits = text.get(..end)?;
        if whole == 0 && end < 2 {
            return None;
        }
        let mut exponent = 0i32;
        if let Some(b'e' | b'E') = text.get(end) {
            let sign = text.get(end + 1);
            let first = end + 1 + usize::from(matches!(sign, Some(b'+' | b'-')));
            let last = run(first);
            if last > first {
                for digit in text.get(first..last).unwrap_or(&[]) {
                    exponent = exponent
                        .saturating_mul(10)
                        .saturating_add(i32::from(digit - b'0'));
                }
                if sign == Some(&b'-') {
                    exponent = -exponent;
                }
                end = last;
            }
        }
        Some((Literal { digits, exponent }, end))
    }

    /// The digits and the point as they are written.
    pub fn digits(&self) -> &'a [u8] {
        self.digits
    }

    /// The digits from the first one that is not zero, and the power of ten of the place before
    /// that digit: the value is `0.d1 d2 d3 ... * 10^place`.
    fn significant(&self) -> (impl Iterator<Item = u32> + Clone + use<'a>, i32) {
        let point = self.digits.iter().position(|b| *b == b'.');
        let whole = point.unwrap_or(self.digits.len());
        let mut place = self.exponent.saturating_add(whole as i32);
        let mut digits = self.digits;
        while let [first @ (b'0' | b'.'), rest @ ..] = digits {
            turn!();
            place = place.saturating_sub(i32::from(*first == b'0'));
            digits = rest;
        }
        let values = digits.iter().filter(|b| **b != b'.');
        (values.map(|b| u32::from(b - b'0')), place)
    }

    /// The double nearest to the value, ties to even.
    pub fn value(&self) -> f64 {
        let (mut digits, mut place) = self.significant();
        let mut head = 0u64;
        for digit in digits.by_ref().take(19) {
            turn!();
            head = head * 10 + u64::from(digit);
            place = place.saturating_sub(1);
        }
        let cut = digits.any(|digit| digit != 0);
        // A head of 19 digits is below 10^19, so below this range the value is less than half of
        // the smallest double, 2.47e-324.
        if head == 0 || place < -342 {
            return 0.0;
        }
        if place > 308 {
            return f64::INFINITY;
        }
        self.round(head, cut, place)
    }

    /// The double nearest to `head * 10^ten`, or to a value between it and `(head + 1) * 10^ten`
    /// when digits after `head` were `cut`.
    fn round(&self, head: u64, cut: bool, ten: i32) -> f64 {
        // 10^ten = 5^(STEP * n + rest) * 2^ten, and the power with `rest` is exact.
        let from_first = (ten + STEP * ORIGIN) as u32;
        let (index, rest) = (from_first / STEP as u32, from_first % STEP as u32);
        let mut factor = [head as u32, (head >> 32) as u32, 0, 0];
        scale(&mut factor, &mut 2, rest);
        let normal = leading_zeros(&factor);
        shift_left(&mut factor, normal);
        let power = POWERS.get(index as usize).unwrap_or(&[0; 4]);
        // The value is `high * 2^two`. The factors are normal, so the product has at most one
        // leading zero.
        let [high, low] = product(&factor, power);
        let mut two = power_exponent(index as i32 - ORIGIN) + ten - normal as i32 + 192;
        let normal = high.leading_zeros();
        let high = high << normal | low >> 1 >> (63 - normal);
        two -= normal as i32;
        // 53 bits of `high` are the mantissa; a subnormal has fewer.
        let mut drop = 11;
        two += 11;
        if two < SMALLEST {
            drop += SMALLEST - two;
            two = SMALLEST;
        }
        if drop > 65 {
            return 0.0;
        }
        let mantissa = high.checked_shr(drop as u32).unwrap_or(0);
        // The distance of `high` from the halfway point, modulo 2^64. At 65 the whole of `high`
        // lies below the smallest mantissa and near its half.
        let mut distance = 0;
        if drop < 65 {
            distance = (high << (64 - drop) >> (64 - drop)).wrapping_sub(1 << (drop - 1));
        }
        // `high` is below the exact product by less than two units: one from the bits after it,
        // the rest from the power, which is rounded down in its 128th bit. A cut head is at least
        // 10^18, so the digits it lacks weigh less than 2^64 / 10^18 < 19 units.
        let error = if cut { 20 } else { 1 };
        let up = if distance.wrapping_add(error) <= 2 * error {
            match self.order(mantissa * 2 + 1, two - 1) {
                Ordering::Less => false,
                Ordering::Equal => mantissa & 1 == 1,
                Ordering::Greater => true,
            }
        } else {
            (distance as i64) > 0
        };
        // The implicit bit of a normal mantissa adds one to the exponent field, and so does a
        // mantissa that rounds up to 2^53.
        let field = (two - SMALLEST) as u64;
        if field > 2045 {
            return f64::INFINITY;
        }
        f64::from_bits((field << 52) + mantissa + u64::from(up))
    }

    /// The double nearest to the value when it is a whole number of at most 2^53, without
    /// arithmetic on doubles: `1e2` is 100, and `0.99999999999999999999` is 1.
    pub fn whole(&self) -> Option<u64> {
        let (mut digits, mut place) = self.significant();
        let mut number = 0u64;
        // Nothing below the first unit is read here. The text ends before the unit or the number
        // passes the limit after 17 turns.
        while place > 0 {
            turn!();
            let Some(digit) = digits.next() else {
                if number == 0 {
                    break;
                }
                place -= 1;
                number *= 10;
                if number > LARGEST_WHOLE + 1 {
                    return None;
                }
                continue;
            };
            place -= 1;
            number = number * 10 + u64::from(digit);
            if number > LARGEST_WHOLE + 1 {
                return None;
            }
        }
        if digits.any(|digit| digit != 0) {
            return self.near(number);
        }
        // 2^53 + 1 is halfway between two doubles and rounds to the even one, 2^53.
        Some(number.min(LARGEST_WHOLE))
    }

    /// The double nearest to a value between `number` and `number + 1`, when it is one of the two.
    #[cold]
    #[inline(never)]
    fn near(&self, number: u64) -> Option<u64> {
        if number >= LARGEST_WHOLE {
            return (number == LARGEST_WHOLE).then_some(number);
        }
        // Doubles of this size are 2^(1 - places) apart, so the nearest one is whole within
        // 2^-places of a whole number. Above 0 they are as dense as subnormals, and below 1 they
        // are 2^-53 apart.
        let (places, above) = match number.checked_ilog2() {
            Some(log) => (
                53 - log,
                self.order(number << (53 - log) | 1, log as i32 - 53),
            ),
            None => (54, self.order(1, SMALLEST - 1)),
        };
        match above {
            Ordering::Less => return Some(number),
            Ordering::Equal if number << (places - 1) & 1 == 0 => return Some(number),
            _ => {}
        }
        let below = self.order(((number + 1) << places) - 1, -(places as i32));
        (below != Ordering::Less).then_some(number + 1)
    }

    /// Compares the value, which is not zero, with `number * 2^two`, which has the precision of a
    /// double or is halfway between two doubles.
    #[cold]
    #[inline(never)]
    fn order(&self, number: u64, mut two: i32) -> Ordering {
        let (mut digits, mut place) = self.significant();
        // The value is in 10^(place - 1)..10^place and the other one in 2^(bits - 1)..2^bits. The
        // factor is log10(2); its error is below one for the exponents of doubles. Past these two
        // tests the values are within a factor of 1000, which bounds the integers below.
        let bits = two + 64 - number.leading_zeros() as i32;
        let tens = (bits * 1233) >> 12;
        if place > tens + 2 {
            return Ordering::Greater;
        }
        if place < tens - 1 {
            return Ordering::Less;
        }
        let (mut left, mut right) = ([0u32; WORDS], [0u32; WORDS]);
        let (mut left_used, mut right_used) = (0, 2);
        let (mut group, mut weight) = (0u32, 1u32);
        for digit in digits.by_ref().take(SIGNIFICANT as usize) {
            turn!();
            group = group * 10 + digit;
            weight *= 10;
            place -= 1;
            if weight == 1_000_000_000 {
                multiply(&mut left, &mut left_used, weight, group);
                (group, weight) = (0, 1);
            }
        }
        multiply(&mut left, &mut left_used, weight, group);
        // left * 10^place against right * 2^two
        if let Some([low, high]) = right.first_chunk_mut() {
            (*low, *high) = (number as u32, (number >> 32) as u32);
        }
        if place < 0 {
            scale(&mut right, &mut right_used, place.unsigned_abs());
        } else {
            scale(&mut left, &mut left_used, place.unsigned_abs());
        }
        two -= place;
        let wider = if two < 0 { &mut left } else { &mut right };
        shift_left(wider, two.unsigned_abs());
        let order = left.iter().rev().cmp(right.iter().rev());
        if order == Ordering::Equal && digits.any(|digit| digit != 0) {
            return Ordering::Greater;
        }
        order
    }
}

/// The power of two of the last place of a subnormal double.
const SMALLEST: i32 = -1074;

/// The distance of the exponents of [`POWERS`]: 5^27 has 63 bits, so a head of 64 bits times a
/// power below the distance fits four words.
const STEP: i32 = 28;
/// The position of 5^0 in [`POWERS`].
const ORIGIN: i32 = 13;
const COUNT: usize = 25;

/// 5^(STEP * (i - ORIGIN)) as 128 bits with the top bit set, rounded down, in little-endian words.
static POWERS: [[u32; 4]; COUNT] = powers();

/// The exponent that belongs to an entry of [`POWERS`]: the power is `entry * 2^exponent`.
const fn power_exponent(step: i32) -> i32 {
    // 152170 / 2^16 is log2(5); `powers` checks the result for every entry.
    ((step * STEP * 152_170) >> 16) - 127
}

const fn powers() -> [[u32; 4]; COUNT] {
    // 2^992 divided by 5^364 has 147 bits, so 128 bits remain after the last division.
    const LONG: usize = 32;
    let mut out = [[0; 4]; COUNT];
    let mut up = [0u32; LONG];
    let mut down = [0u32; LONG];
    up[0] = 1;
    down[LONG - 1] = 1;
    let mut step = 0;
    while step <= ORIGIN {
        if ORIGIN + step < COUNT as i32 {
            let (words, exponent) = top(&up);
            assert!(exponent == power_exponent(step));
            out[(ORIGIN + step) as usize] = words;
        }
        let (words, exponent) = top(&down);
        if step > 0 {
            assert!(exponent - 32 * (LONG as i32 - 1) == power_exponent(-step));
            out[(ORIGIN - step) as usize] = words;
        }
        let mut turn = 0;
        while turn < STEP {
            let (mut carry, mut remainder, mut i) = (0u64, 0u64, 0);
            while i < LONG {
                carry += up[i] as u64 * 5;
                up[i] = carry as u32;
                carry >>= 32;
                let from_top = LONG - 1 - i;
                remainder = remainder << 32 | down[from_top] as u64;
                down[from_top] = (remainder / 5) as u32;
                remainder %= 5;
                i += 1;
            }
            turn += 1;
        }
        step += 1;
    }
    out
}

/// The 128 bits from the top bit that is set, and the power of two of the last of them.
const fn top(words: &[u32]) -> ([u32; 4], i32) {
    let mut last = words.len() - 1;
    while words[last] == 0 {
        last -= 1;
    }
    let shift = words[last].leading_zeros();
    let mut out = [0; 4];
    let mut i = 0;
    while i < 4 {
        let high = if last >= i { words[last - i] } else { 0 } as u64;
        let low = if last > i { words[last - i - 1] } else { 0 } as u64;
        out[3 - i] = ((high << 32 | low) << shift >> 32) as u32;
        i += 1;
    }
    (out, last as i32 * 32 + 31 - shift as i32 - 127)
}

/// The upper 128 bits of a product of 256 bits, the higher half first.
fn product(a: &[u32; 4], b: &[u32; 4]) -> [u64; 2] {
    let mut words = [0u32; 8];
    for (i, x) in a.iter().enumerate() {
        let mut carry = 0u64;
        for (word, y) in words.iter_mut().skip(i).zip(b.iter().chain(&[0])) {
            turn!();
            carry += u64::from(*x) * u64::from(*y) + u64::from(*word);
            *word = carry as u32;
            carry >>= 32;
        }
    }
    let [.., w4, w5, w6, w7] = words.map(u64::from);
    [w7 << 32 | w6, w5 << 32 | w4]
}

/// Multiplies a little-endian integer in place and adds `plus`. The words from `used` are zero.
#[inline(never)]
fn multiply(words: &mut [u32], used: &mut usize, by: u32, plus: u32) {
    let mut carry = u64::from(plus);
    for word in words.iter_mut().take(*used) {
        turn!();
        carry += u64::from(*word) * u64::from(by);
        *word = carry as u32;
        carry >>= 32;
    }
    if carry != 0
        && let Some(word) = words.get_mut(*used)
    {
        *word = carry as u32;
        *used += 1;
    }
}

/// Multiplies by `5^power`, 13 powers at a time: 5^13 fits a word.
fn scale(words: &mut [u32], used: &mut usize, mut power: u32) {
    while power > 0 {
        let some = power.min(13);
        multiply(words, used, 5u32.pow(some), 0);
        power -= some;
    }
}

/// The zero bits above the highest bit that is set; 0 for zero.
fn leading_zeros(words: &[u32]) -> u32 {
    let top = words.iter().rev().zip(0..).find(|(word, _)| **word != 0);
    top.map_or(0, |(word, empty)| empty * 32 + word.leading_zeros())
}

/// Multiplies by `2^by`. The bits above the last word are lost.
fn shift_left(words: &mut [u32], by: u32) {
    let (skip, bits) = ((by / 32) as usize, by % 32);
    for at in (0..words.len()).rev() {
        turn!();
        // A position below 0 wraps and has no word.
        let word = |from: usize| {
            words
                .get(at.wrapping_sub(from))
                .map_or(0, |w| u64::from(*w))
        };
        let wide = (word(skip) << 32 | word(skip + 1)) << bits;
        if let Some(word) = words.get_mut(at) {
            *word = (wide >> 32) as u32;
        }
    }
}

#[cfg(test)]
#[path = "decimal_tests.rs"]
mod work;
