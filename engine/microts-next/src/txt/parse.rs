//! Texts as numbers.

use alloc::string::String;

use super::lent::{Str, View};
use super::shape::{trim, trim_start};
use crate::num;

/// The characters of every numeral that the three functions accept, of every radix.
fn is_numeral(unit: &u16) -> bool {
    u8::try_from(*unit)
        .is_ok_and(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

/// A numeral of a wide text that is up to this long is read on the stack.
const ROOM: usize = 40;

/// Reads the numeral of a wide text in ASCII. **One with more than 40 characters takes an
/// allocation**; no text of a double has more than 25.
fn narrowed(numeral: &[u16], read: impl FnOnce(&str) -> f64) -> f64 {
    let bytes = numeral.iter().map(|unit| *unit as u8);
    let mut short = [0; ROOM];
    if let Some(short) = short.get_mut(..numeral.len()) {
        for (slot, byte) in short.iter_mut().zip(bytes) {
            *slot = byte;
        }
        return read(core::str::from_utf8(short).unwrap_or(""));
    }
    read(&String::from_utf8(bytes.collect()).unwrap_or_default())
}

/// Reads the numeral at the start of a text, after white space.
fn prefix(text: Str, read: impl FnOnce(&str) -> f64) -> f64 {
    match text.0 {
        View::Ascii(ascii) => read(ascii),
        View::Wide(_) => {
            let View::Wide(units) = trim_start(text).0 else {
                return f64::NAN;
            };
            let len = units.iter().take_while(|unit| is_numeral(unit)).count();
            narrowed(units.get(..len).unwrap_or(&[]), read)
        }
    }
}

/// `parseInt(text, radix)`, and radix 0 for an absent radix: see [`num::parse_int`].
pub fn parse_int(text: Str, radix: i32) -> f64 {
    prefix(text, |numeral| num::parse_int(numeral, radix))
}

/// `parseFloat(text)`: see [`num::parse_float`].
pub fn parse_float(text: Str) -> f64 {
    prefix(text, num::parse_float)
}

/// `Number(text)`: see [`num::from_string`].
pub fn number_from_text(text: Str) -> f64 {
    match text.0 {
        View::Ascii(ascii) => num::from_string(ascii),
        View::Wide(_) => match trim(text).0 {
            View::Wide(units) if units.iter().all(is_numeral) => narrowed(units, num::from_string),
            _ => f64::NAN,
        },
    }
}
