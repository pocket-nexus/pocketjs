//! `json`: what the lines of `json_guest` do not state. Errors and their order, the nesting
//! limit, texts and keys, and the parts of the writer.

use microts::json::{Error, Kind, Scan, Writer, indent_count, indent_text, quote, quote_into};

/// Passes over the value of a text.
fn check(text: &str, limit: u32) -> Result<(), Error> {
    let mut scan = Scan::new(text, limit);
    scan.skip();
    scan.finish()
}

#[test]
fn a_text_that_is_not_json_is_a_syntax_error() {
    for text in [
        "",
        " ",
        "nul",
        "nulll",
        "True",
        "undefined",
        "NaN",
        "Infinity",
        "-Infinity",
        "-",
        "+1",
        "01",
        "-01",
        "00",
        "1.",
        ".5",
        "-.5",
        "1.e1",
        "1e",
        "1e+",
        "1E-",
        "0x10",
        "1_000",
        "1 2",
        "1,",
        "[",
        "]",
        "[1",
        "[1,",
        "[1,]",
        "[,1]",
        "[1 2]",
        "[1}",
        "{",
        "}",
        "{a:1}",
        "{'a':1}",
        "{\"a\"}",
        "{\"a\":}",
        "{\"a\":1,}",
        "{,}",
        "{\"a\" 1}",
        "{\"a\":1 \"b\":2}",
        "{1:2}",
        "{\"a\":1]",
        "\"",
        "\"a",
        "\"\\\"",
        "\"\\x41\"",
        "\"\\u12\"",
        "\"\\u12g4\"",
        "\"\\u+123\"",
        "\"\\'\"",
        "\"\n\"",
        "\"\t\"",
        "\"\0\"",
        "\"\u{1f}\"",
        "null\0",
        "\0null",
        "\u{feff}1",
        "\u{a0}1",
        "\u{b}1",
        "\u{c}1",
        "\u{2028}1",
        "/**/1",
        "1//",
        "'a'",
        "\"\\ud800\\u\"",
        "\"\\ud800\\udc0\"",
        "\"a\"\"b\"",
        "[]]",
        "{}}",
    ] {
        assert_eq!(check(text, 64), Err(Error::Syntax), "{text:?}");
    }
}

#[test]
fn a_text_of_json_is_passed_over() {
    for text in [
        "null",
        " \t\r\n-0.0e-0 \n",
        "\"\u{7f}\u{2028}\u{feff}\"",
        "\"\\u0000\\/\"",
        "[[],{},[{}]]",
        "{\"\":{\"\":[]},\"\":1}",
        "1E400",
        "\"\\ud800\\ud800\"",
    ] {
        assert_eq!(check(text, 64), Ok(()), "{text:?}");
    }
}

#[test]
fn the_limit_counts_the_arrays_and_objects_that_are_open() {
    let nested = |levels: usize| "[".repeat(levels) + &"]".repeat(levels);
    assert_eq!(check("1", 0), Ok(()));
    assert_eq!(check("[]", 0), Err(Error::Depth));
    assert_eq!(check(&nested(64), 64), Ok(()));
    assert_eq!(check(&nested(65), 64), Err(Error::Depth));
    // Siblings do not add up.
    assert_eq!(check("[[],{\"a\":[]},[[]]]", 3), Ok(()));
    assert_eq!(check("[[],{\"a\":[]},[[[]]]]", 3), Err(Error::Depth));
    // The limit bounds the stack, whatever the length of the text.
    assert_eq!(check(&"[".repeat(1_000_000), 64), Err(Error::Depth));
    assert_eq!(check(&"{\"a\":".repeat(1_000_000), 64), Err(Error::Depth));
}

#[test]
fn the_first_error_of_the_text_is_reported() {
    assert_eq!(check("[[[1", 2), Err(Error::Depth));
    assert_eq!(check("[1 [[[", 2), Err(Error::Syntax));
    assert_eq!(check("[[[]]] x", 2), Err(Error::Depth));
}

#[test]
fn after_an_error_every_answer_is_empty() {
    let mut scan = Scan::new("[1, x, [2], {\"a\": 3}, \"b\", true, null]", 64);
    assert!(scan.array() && scan.item());
    assert_eq!(scan.number(), Some(1.0));
    assert!(scan.item());
    assert_eq!((scan.kind(), scan.number()), (None, None));
    assert!(!scan.item() && !scan.array() && !scan.object() && !scan.null());
    assert!(scan.name().is_none() && scan.key(&["a"]).is_none() && scan.kind().is_none());
    assert!(scan.string().is_none() && scan.boolean().is_none() && scan.whole::<u8>().is_none());
    assert_eq!(scan.finish(), Err(Error::Syntax));
}

#[test]
fn a_value_of_another_kind_is_passed_over() {
    let mut scan = Scan::new("[{\"a\": [1]}, \"x\", 2, null, [3], 4]", 64);
    assert!(scan.array());
    assert!(scan.item() && scan.number().is_none());
    assert!(scan.item() && scan.boolean().is_none());
    assert!(scan.item() && scan.string().is_none());
    assert!(scan.item() && !scan.array());
    assert!(scan.item() && !scan.object());
    assert!(scan.item() && !scan.null() && scan.whole() == Some(4u8));
    assert!(!scan.item());
    assert_eq!(scan.finish(), Ok(()));
}

#[test]
fn a_copy_reads_the_same_part_again() {
    let mut scan = Scan::new("[{\"v\": 1, \"kind\": \"b\"}, 5]", 64);
    assert!(scan.array() && scan.item());
    let mut ahead = scan;
    assert!(ahead.object());
    assert_eq!(
        (ahead.key(&["kind"]), ahead.one_of(&["a", "b"])),
        (Some(0), Some(1))
    );
    assert!(scan.object());
    assert_eq!((scan.key(&["v"]), scan.whole()), (Some(0), Some(1i32)));
    assert_eq!(scan.key(&["v"]), None);
    assert!(scan.item() && scan.whole() == Some(5i32) && !scan.item());
    assert_eq!(scan.finish(), Ok(()));
}

#[test]
fn a_name_with_an_escape_is_the_name_it_writes() {
    let mut scan = Scan::new(
        r#"{"\u0061b": 1, "a\u0062c": 2, "a": 3, "\ud83d\ude00": 4, "\ud83d": 5, "ab\n": 6}"#,
        64,
    );
    assert!(scan.object());
    let names = ["ab", "\u{1f600}", "\u{fffd}", "ab\n"];
    let mut seen = Vec::new();
    while let Some(at) = scan.key(&names) {
        seen.push((at, scan.whole::<i32>()));
    }
    assert_eq!(
        seen,
        [(0, Some(1)), (1, Some(4)), (2, Some(5)), (3, Some(6))]
    );
}

#[test]
fn a_string_lends_its_text_and_is_copied_once() {
    let mut scan = Scan::new(r#"["plain", "a\nb", "\ud83d\ude00\ud83d!"]"#, 64);
    assert!(scan.array() && scan.item());
    let plain = scan.text().expect("a string");
    assert_eq!(
        (plain.plain(), plain.lent().as_ref()),
        (Some("plain"), "plain")
    );
    assert!(plain.is("plain") && !plain.is("plaim") && !plain.is("plai"));
    assert!(scan.item());
    let written = scan.text().expect("a string");
    assert_eq!((written.plain(), written.lent().as_ref()), (None, "a\nb"));
    assert!(
        written.is("a\nb") && !written.is("a\nc") && !written.is("x\nb") && !written.is("a\\n")
    );
    assert!(scan.item());
    let owned = scan.string().expect("a string");
    assert_eq!(
        (owned.as_str(), owned.capacity()),
        ("\u{1f600}\u{fffd}!", 8)
    );
}

#[test]
fn the_kind_is_that_of_the_first_character() {
    let kinds = [
        ("null", Some(Kind::Null)),
        (" true", Some(Kind::Boolean)),
        ("false", Some(Kind::Boolean)),
        ("-1", Some(Kind::Number)),
        ("9", Some(Kind::Number)),
        ("\"\"", Some(Kind::Text)),
        ("[", Some(Kind::Array)),
        ("{", Some(Kind::Object)),
        ("]", None),
        ("", None),
    ];
    for (text, kind) in kinds {
        assert_eq!(Scan::new(text, 1).kind(), kind, "{text}");
    }
}

#[test]
fn a_writer_appends_and_reports_its_depth() {
    let mut out = Writer::new(String::from("x="), "");
    assert_eq!(out.nested(0), Err(Error::Depth));
    out.array();
    out.item();
    assert_eq!((out.nested(1), out.nested(2)), (Err(Error::Depth), Ok(())));
    out.object();
    out.end_object();
    out.item();
    assert_eq!(out.nested(2), Ok(()));
    out.raw("1");
    out.end_array();
    assert_eq!(out.finish(), "x=[{},1]");
}

#[test]
fn an_indent_has_at_most_ten_units() {
    assert_eq!(
        [-1, 0, 3, 10, 11, i32::MAX].map(|count| indent_count(count).len()),
        [0, 0, 3, 10, 10, 10]
    );
    assert_eq!(indent_text("0123456789"), "0123456789");
    assert_eq!(indent_text("0123456789a"), "0123456789");
    assert_eq!(indent_text("12345678\u{1f600}x"), "12345678\u{1f600}");
    assert_eq!(indent_text("123456789\u{1f600}"), "123456789\u{fffd}");
}

#[test]
fn a_quoted_text_is_one_line_of_json() {
    assert_eq!(quote(""), "\"\"");
    assert_eq!(
        quote("a\"b\\c/\u{7f}\u{2028}\u{1f600}\u{fffd}"),
        "\"a\\\"b\\\\c/\u{7f}\u{2028}\u{1f600}\u{fffd}\""
    );
    let controls: String = (0..0x20u8).map(char::from).collect();
    let mut out = String::new();
    quote_into(&mut out, &controls);
    assert_eq!(
        out,
        concat!(
            r#""\u0000\u0001\u0002\u0003\u0004\u0005\u0006\u0007\b\t\n\u000b\f\r\u000e\u000f"#,
            r#"\u0010\u0011\u0012\u0013\u0014\u0015\u0016\u0017\u0018\u0019\u001a\u001b\u001c\u001d\u001e\u001f""#,
        )
    );
    let mut scan = Scan::new(&out, 0);
    assert_eq!(scan.string(), Some(controls));
}
