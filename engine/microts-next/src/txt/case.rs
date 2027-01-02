//! Case mapping.

use alloc::string::String;

use super::lent::{Str, View};
use super::owned::Text;
use super::parts::Size;
use super::read::{chars, code_point_at};

/// `text.toUpperCase()`.
///
/// Both case functions use the full, locale-independent Unicode mapping of `core` and `alloc`,
/// with multi-character results (`ß` gives `SS`) and the final sigma, in the Unicode version of
/// the Rust toolchain. Half of a pair stays as it is. A narrow text is mapped without the tables.
/// They are linked into every program that calls the function, because its operand can be wide.
pub fn to_upper_case(text: Str) -> Text {
    match text.0 {
        View::Ascii(ascii) => narrow(ascii, u8::to_ascii_uppercase, str::to_ascii_uppercase),
        View::Wide(_) => {
            let mut out = Text::with_room(text.size());
            for character in chars(text) {
                map(&mut out, character, |c| c.to_uppercase());
            }
            out
        }
    }
}

/// `text.toLowerCase()`, by the mapping described at [`to_upper_case`].
pub fn to_lower_case(text: Str) -> Text {
    match text.0 {
        View::Ascii(ascii) => narrow(ascii, u8::to_ascii_lowercase, str::to_ascii_lowercase),
        View::Wide(units) if units.contains(&SIGMA) => lower_with_sigma(text),
        View::Wide(_) => {
            let mut out = Text::with_room(text.size());
            for character in chars(text) {
                map(&mut out, character, |c| c.to_lowercase());
            }
            out
        }
    }
}

fn narrow(ascii: &str, unit: fn(&u8) -> u8, all: fn(&str) -> String) -> Text {
    match ascii.as_bytes() {
        [byte] => Text::ascii_unit(u16::from(unit(byte))),
        _ => Text::narrow(all(ascii)),
    }
}

/// No character in this range has a case: radicals, kana, hangul letters, ideographs and Yi.
const CASELESS: core::ops::RangeInclusive<u32> = 0x2e80..=0xa63f;

fn map<I: Iterator<Item = char>>(out: &mut Text, character: Str, cased: impl Fn(char) -> I) {
    let code = code_point_at(character, 0).unwrap_or(0) as u32;
    match char::from_u32(code).filter(|_| !CASELESS.contains(&code)) {
        // One character gives up to three.
        Some(code) => {
            for mapped in cased(code) {
                out.push(Str::wide(mapped.encode_utf16(&mut [0; 2])));
            }
        }
        None => out.push(character),
    }
}

/// The capital letter whose lower case depends on the letters around it.
const SIGMA: u16 = 0x3a3;

/// The lower case of a text with a capital sigma. `str::to_lowercase` of `alloc` has the rule for
/// it, so each stretch between lone halves goes through UTF-8. A lone half has no case and ends
/// the context of a sigma as the end of the text does. This is the one mapping that takes more than
/// one allocation: the stretch, its lower case and the result.
#[inline(never)]
fn lower_with_sigma(text: Str) -> Text {
    let mut out = Text::with_room(Size::NONE);
    let mut stretch = String::new();
    for character in char::decode_utf16(text.units()) {
        match character {
            Ok(character) => stretch.push(character),
            Err(half) => {
                out.push_utf8(&stretch.to_lowercase());
                stretch.clear();
                out.push(Str::wide(&[half.unpaired_surrogate()]));
            }
        }
    }
    if out.lend().is_empty() {
        return Text::from_utf8(stretch.to_lowercase());
    }
    out.push_utf8(&stretch.to_lowercase());
    out
}
