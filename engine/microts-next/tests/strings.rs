//! `text` against the results of a JavaScript engine, and the contracts without one.

mod support;

use microts::{String, Vec, text};
use support::{Item, Row, Value, check};

#[test]
fn strings_equal_javascript() {
    check(fixture!("text.tsv"), |row| {
        let int = |index| row.arg::<i32>(index);
        if row.op == "text.fromCodePoint" {
            return text::from_code_point(int(0)).value();
        }
        if row.op == "text.fromCharCode" {
            return text::from_char_code(int(0)).value();
        }
        let s: String = row.arg(0);
        let pattern = || row.arg::<String>(1);
        match row.op.as_str() {
            "text.length" => text::length(&s).value(),
            "text.codePointCount" => text::code_point_count(&s).value(),
            "text.codePoints" => text::code_points(&s).value(),
            "text.chars" => text::chars(&s).value(),
            "text.at" => text::at(&s, int(1)).value(),
            "text.charAt" => text::char_at(&s, int(1)).value(),
            "text.charCodeAt" => text::char_code_at(&s, int(1)).value(),
            "text.codePointAt" => text::code_point_at(&s, int(1)).value(),
            "text.slice" => text::slice(&s, int(1), int(2)).value(),
            "text.substring" => text::substring(&s, int(1), int(2)).value(),
            "text.indexOf" => text::index_of(&s, &pattern(), int(2)).value(),
            "text.lastIndexOf" => text::last_index_of(&s, &pattern(), int(2)).value(),
            "text.includes" => text::includes(&s, &pattern(), int(2)).value(),
            "text.startsWith" => text::starts_with(&s, &pattern(), int(2)).value(),
            "text.endsWith" => text::ends_with(&s, &pattern(), int(2)).value(),
            "text.split" => text::split(&s, &pattern()).value(),
            "text.replace" => text::replace(&s, &pattern(), &row.arg::<String>(2)).value(),
            "text.replaceAll" => text::replace_all(&s, &pattern(), &row.arg::<String>(2)).value(),
            "text.compare" => (text::compare(&s, &pattern()) as i32).value(),
            "text.eq" => text::eq(&s, &pattern()).value(),
            "text.toUpperCase" => text::to_upper_case(&s).value(),
            "text.toLowerCase" => text::to_lower_case(&s).value(),
            "text.trim" => text::trim(&s).value(),
            "text.trimStart" => text::trim_start(&s).value(),
            "text.trimEnd" => text::trim_end(&s).value(),
            "text.padStart" => text::pad_start(&s, int(1), &row.arg::<String>(2)).value(),
            "text.padEnd" => text::pad_end(&s, int(1), &row.arg::<String>(2)).value(),
            "text.repeat" => text::repeat(&s, int(1)).value(),
            op => panic!("unknown operation {op}"),
        }
    });
}

#[test]
fn formatting_equals_javascript() {
    check(fixture!("format.tsv"), |row| match row.op.as_str() {
        "text.format" => display(row).value(),
        "text.toFixed" => match row.try_arg::<f32>(0) {
            Some(value) => text::to_fixed(value, row.arg(1)).value(),
            None => text::to_fixed(row.arg::<f64>(0), row.arg(1)).value(),
        },
        "text.fromIntRadix" => from_int_radix(row).value(),
        op => panic!("unknown operation {op}"),
    });
}

/// Writes argument 0 at every integer type that holds it; the texts are equal.
fn from_int_radix(row: &Row) -> String {
    let mut texts: Vec<String> = Vec::new();
    macro_rules! at {
        ($($ty:ty)*) => { $(
            if let Some(value) = row.try_arg::<$ty>(0) {
                texts.push(text::from_int_radix(value, row.arg(1)));
            }
        )* };
    }
    at!(i8 i16 i32 i64 u8 u16 u32 u64 usize);
    let first = texts.first().expect("a type holds the value").clone();
    assert!(texts.iter().all(|text| *text == first), "{texts:?}");
    first
}

/// Formats argument 0 at every Rust type that holds it; the texts are equal.
fn display(row: &Row) -> String {
    let mut texts: Vec<String> = Vec::new();
    macro_rules! at {
        ($($ty:ty),*) => { $(
            if let Some(value) = row.try_arg::<$ty>(0) {
                let text = text::format((&value,));
                // The same text in a container of one element, except for an absent element.
                if row.expected() != &Value::Str("undefined".into()) {
                    assert_eq!(text::format((&[value],)), text);
                }
                texts.push(text);
            }
        )* };
    }
    at!(
        i8,
        i16,
        i32,
        i64,
        u8,
        u16,
        u32,
        u64,
        usize,
        f32,
        f64,
        bool,
        String,
        (),
        Option<i32>
    );
    at!(
        Vec<i32>,
        Vec<f64>,
        Vec<String>,
        Vec<bool>,
        Vec<Option<i32>>,
        Vec<Vec<i32>>
    );
    let first = texts
        .first()
        .unwrap_or_else(|| panic!("no type holds the value of {}", row.op))
        .clone();
    assert!(texts.iter().all(|text| *text == first), "{texts:?}");
    first
}

#[test]
fn format_concatenates_and_allocates_once_for_exact_lengths() {
    let (name, count) = (String::from("caf\u{e9}"), -12i32);
    let line = text::format((&name, ": ", &count, "/", &u64::MAX, " ", &None::<i32>));
    assert_eq!(line, "caf\u{e9}: -12/18446744073709551615 undefined");
    assert_eq!(line.capacity(), line.len());
    for value in [0, 9, 10, 99, 100, i32::MAX, i32::MIN, -1, -10] {
        let text = text::format((&value,));
        assert_eq!(
            (text.as_str(), text.capacity()),
            (value.to_string().as_str(), text.len())
        );
    }

    let mut out = String::from("x");
    text::append(
        &mut out,
        ("=", &1.5f64, &[1, 2], &('a'.to_string(), 2i32, true)),
    );
    assert_eq!(out, "x=1.51,2a,2,true");
}

#[test]
fn an_absent_element_of_a_tuple_or_an_array_is_empty() {
    // JavaScript: String([1, undefined, "a"]) is "1,,a", and String(undefined) is "undefined".
    assert_eq!(text::format((&(1, None::<i32>, "a"),)), "1,,a");
    assert_eq!(text::format((&(None::<i32>, ()),)), ",");
    assert_eq!(text::format((&[(), ()], &())), ",undefined");
}

#[test]
fn a_single_precision_value_prints_its_own_shortest_text() {
    assert_eq!(text::format((&0.1f32,)), "0.1");
    assert_eq!(text::format((&f64::from(0.1f32),)), "0.10000000149011612");
}

/// JavaScript: `(10).toString(37)` throws a RangeError.
#[test]
fn a_radix_outside_the_range_panics() {
    for radix in [i32::MIN, -2, 0, 1, 37, i32::MAX] {
        assert!(
            std::panic::catch_unwind(|| text::from_int_radix(10i32, radix)).is_err(),
            "{radix}"
        );
    }
}

#[test]
fn arguments_javascript_rejects_panic() {
    for digits in [i32::MIN, -1, 101, i32::MAX] {
        let fixed = std::panic::catch_unwind(|| text::to_fixed(1.25f64, digits));
        assert!(fixed.is_err(), "{digits}");
    }
    for count in [i32::MIN, -1] {
        let repeated = std::panic::catch_unwind(|| text::repeat("ab", count));
        assert!(repeated.is_err(), "{count}");
    }
    for index in [i32::MIN, -1, 3, i32::MAX] {
        let code = std::panic::catch_unwind(|| text::char_code_at("a\u{1f600}", index));
        assert!(code.is_err(), "{index}");
    }
}

#[test]
fn a_replacement_sees_the_halves_of_a_split_pair() {
    // JavaScript: "\u{1f600}".replaceAll("", "($`)") is "()\ud83d(\ud83d)\ude00(\u{1f600})".
    assert_eq!(
        text::replace_all("\u{1f600}", "", "($`)"),
        "()\u{fffd}(\u{fffd})\u{fffd}(\u{1f600})"
    );
}

#[test]
fn capacity_strings_hold_whole_characters() {
    let fits: microts::heapless::String<6> = text::cap_from("ab\u{1f600}");
    assert_eq!(fits.as_str(), "ab\u{1f600}");
    assert_eq!(text::format((&fits, &1)), "ab\u{1f600}1");
    let overflow = std::panic::catch_unwind(|| text::cap_from::<5>("ab\u{1f600}c"));
    if cfg!(debug_assertions) {
        assert!(overflow.is_err());
    } else {
        assert_eq!(overflow.expect("a release build drops").as_str(), "ab");
    }
}
