//! The allocations of the operations on texts, counted, for both widths.
//!
//! The units of the operands do not matter to these counts, so each row runs with an ASCII text
//! and with one that has other units.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::hint::black_box;

use microts::txt::{self, END, Str, Text};

struct Counting;

thread_local! {
    static COUNT: Cell<usize> = const { Cell::new(0) };
}

fn added() {
    COUNT.with(|count| count.set(count.get() + 1));
}

// SAFETY: every call goes to the allocator of the system with the arguments it came with.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        added();
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        unsafe { System.dealloc(block, layout) }
    }
    unsafe fn realloc(&self, block: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        added();
        unsafe { System.realloc(block, layout, size) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// The allocations and growths of `run`.
fn count<T>(run: impl FnOnce() -> T) -> usize {
    let before = COUNT.with(Cell::get);
    let result = black_box(run());
    let after = COUNT.with(Cell::get);
    drop(result);
    after - before
}

/// A text of 400 units, a part of it, and a separator that occurs in it.
struct Sample {
    text: Text,
    part: Text,
    comma: Text,
    pieces: usize,
}

fn samples() -> [Sample; 2] {
    let sample = |word: &str, comma: &str| Sample {
        text: Text::from(format!("  {word}{comma}").repeat(40).as_str()),
        part: Text::from(word),
        comma: Text::from(comma),
        pieces: 41,
    };
    [
        sample("a word", ","),
        sample("\u{4e2d}\u{6587} \u{1f600}x", "\u{ff0c}"),
    ]
}

#[test]
fn a_read_allocates_nothing() {
    for Sample { text, part, .. } in &samples() {
        let (text, part) = (text.lend(), part.lend());
        let reads: [(&str, &dyn Fn() -> bool); 20] = [
            ("length", &|| txt::length(text) > 0),
            ("s[i]", &|| txt::index(text, 399).is_some()),
            ("unit", &|| txt::unit(text, 399) > 0),
            ("charCodeAt", &|| txt::char_code_at(text, 7).is_some()),
            ("codePointAt", &|| txt::code_point_at(text, 7).is_some()),
            ("at", &|| txt::at(text, -7).is_some()),
            ("charAt", &|| txt::char_at(text, 7).len() == 1),
            ("slice", &|| txt::slice(text, 3, -3).len() > 1),
            ("substring", &|| txt::substring(text, 9, 3).len() > 1),
            ("trim", &|| txt::trim(text).len() > 1),
            ("trimStart", &|| txt::trim_start(text).len() > 1),
            ("trimEnd", &|| txt::trim_end(text).len() > 1),
            ("===", &|| text == part),
            ("<", &|| text < part),
            ("startsWith", &|| txt::starts_with(text, part, 2)),
            ("endsWith", &|| txt::ends_with(text, part, END)),
            ("indexOf", &|| txt::index_of(text, part, 5) > 0),
            ("lastIndexOf", &|| txt::last_index_of(text, part, END) > 0),
            ("includes", &|| txt::includes(text, part, 0)),
            ("len", &|| txt::code_point_count(text) > 0),
        ];
        for (name, read) in reads {
            assert_eq!(count(read), 0, "{name} of {text:?}");
        }
    }
}

#[test]
fn a_loop_over_parts_allocates_nothing() {
    for sample in &samples() {
        let (text, comma) = (sample.text.lend(), sample.comma.lend());
        let mut pieces = 0;
        let split = count(|| {
            for piece in txt::split(text, comma) {
                pieces += usize::from(txt::trim(piece) != comma);
            }
        });
        assert_eq!((split, pieces), (0, sample.pieces));
        assert_eq!(
            count(|| txt::chars(text).filter(|c| c.len() == 2).count()),
            0
        );
    }
}

#[test]
fn a_kept_part_is_one_allocation() {
    for sample in &samples() {
        let (text, comma) = (sample.text.lend(), sample.comma.lend());
        for (name, part) in [
            ("slice", txt::slice(text, 2, 9)),
            ("substring", txt::substring(text, 2, 9)),
            ("trim", txt::trim(text)),
        ] {
            assert_eq!(count(|| part.to_text()), 1, "{name}");
        }
        assert_eq!(count(|| txt::split_lent(text, comma)), 1);
        // The last piece is empty and takes no storage.
        assert_eq!(count(|| txt::split_kept(text, comma)), sample.pieces);
    }
}

#[test]
fn a_part_of_few_units_is_no_allocation_when_it_is_kept() {
    for Sample { text, .. } in &samples() {
        for at in 0..text.lend().len() as i32 {
            let unit = txt::at(text.lend(), at).expect("inside the text");
            assert_eq!(count(|| unit.to_text()), 0);
        }
    }
    let few = Str::wide(&[0x4e2d, 0x61, 0x6587]);
    assert_eq!(count(|| few.to_text()), 0);
    assert_eq!(count(|| few.to_text().clone()), 0);
    assert_eq!(count(|| txt::format((&Str::wide(&[0x5206]), &12))), 0);
    assert_eq!(count(|| txt::from_char_code(0xd83d)), 0);
    assert_eq!(count(|| txt::from_code_point(0x1f600)), 0);
    assert_eq!(count(|| txt::to_upper_case(Str::lit("a"))), 0);
    // Two units in ASCII are bytes of their own.
    assert_eq!(count(|| Str::lit("ab").to_text()), 1);
}

#[test]
fn a_template_and_a_join_are_one_allocation() {
    for sample in &samples() {
        let (text, part) = (sample.text.lend(), sample.part.lend());
        let numbers = (&-1234567, &0.1f64, &1.2345678901234567e-100f64, &u64::MAX);
        assert_eq!(
            count(|| {
                txt::format((
                    &text, numbers.0, &part, numbers.1, numbers.2, numbers.3, &true,
                ))
            }),
            1
        );
        assert_eq!(count(|| txt::format((&text, &part))), 1);
        let texts = [text, part, text];
        assert_eq!(count(|| txt::join(&texts, part)), 1);
        assert_eq!(count(|| txt::join(&[0.1, 1e21, 7.0], part)), 1);
        assert_eq!(count(|| txt::format((&[Some(1), None], &(1, part)))), 1);
    }
}

#[test]
fn the_room_of_an_append_doubles() {
    for sample in &samples() {
        let part = sample.part.lend();
        for (turns, limit) in [(1_000, 12), (10_000, 16)] {
            let appends = count(|| {
                let mut out = Text::EMPTY;
                for turn in 0..turns {
                    txt::append(&mut out, (&part, &turn));
                }
                out
            });
            assert!(appends <= limit, "{appends} allocations in {turns} turns");
        }
        // The room is made once for all parts, and an append of nothing makes none.
        let mut out = Text::lit("line ");
        assert_eq!(count(|| txt::append(&mut out, (&part, &1, &part, &2.5))), 1);
        let mut literal = Text::lit("line");
        assert_eq!(count(|| txt::append(&mut literal, (&Str::EMPTY,))), 0);
    }
}

#[test]
fn a_wide_part_converts_a_narrow_text_once() {
    let mut out = Text::from("a narrow text ".repeat(20).as_str());
    let wide = Str::wide(&[0x4e2d, 0x6587]);
    // One for the conversion, and the growths of 200 units behind 280.
    let appends = count(|| {
        for _ in 0..100 {
            out.push(wide);
        }
    });
    assert!(appends <= 2, "{appends}");
}

#[test]
fn a_replacement_a_padding_and_a_case_are_one_allocation() {
    for sample in &samples() {
        let (text, part, comma) = (sample.text.lend(), sample.part.lend(), sample.comma.lend());
        assert_eq!(count(|| txt::replace(text, part, comma)), 1);
        assert_eq!(count(|| txt::replace_all(text, part, text)), 1);
        assert_eq!(count(|| txt::replace_all(text, comma, Str::lit("$`"))), 1);
        assert_eq!(count(|| txt::pad_start(text, 1000, part)), 1);
        assert_eq!(count(|| txt::repeat(part, 100)), 1);
        assert_eq!(count(|| txt::to_upper_case(text)), 1);
        assert_eq!(count(|| txt::to_lower_case(text)), 1);
    }
}

#[test]
fn a_number_is_read_without_an_allocation_and_written_with_one() {
    let wide: Vec<u16> = "\u{3000} -1234.5678e-3 ".encode_utf16().collect();
    for text in [Str::lit(" -1234.5678e-3 "), Str::wide(&wide)] {
        assert_eq!(count(|| txt::number_from_text(text)), 0);
        assert_eq!(count(|| txt::parse_float(text)), 0);
        assert_eq!(count(|| txt::parse_int(text, 10)), 0);
    }
    assert_eq!(count(|| txt::format((&-1234.5,))), 1);
    assert_eq!(count(|| txt::format((&123,))), 1);
    assert_eq!(count(|| txt::to_fixed(2.5f64, 2)), 1);
    assert_eq!(count(|| txt::from_int_radix(255, 16)), 1);
}

#[test]
fn a_text_crosses_to_the_host_and_back() {
    let [narrow, wide] = samples().map(|sample| sample.text);
    let mut scratch = String::new();
    assert_eq!(count(|| txt::utf8(narrow.lend(), &mut scratch).len()), 0);
    assert_eq!(count(|| txt::utf8(wide.lend(), &mut scratch).len()), 1);
    // The scratch keeps its room.
    assert_eq!(count(|| txt::utf8(wide.lend(), &mut scratch).len()), 0);

    let ascii = String::from("an ASCII result of the host");
    assert_eq!(count(|| Text::from_utf8(ascii)), 0);
    let chinese = String::from("\u{4e2d}\u{6587}\u{4e2d}\u{6587}");
    assert_eq!(count(|| Text::from_utf8(chinese)), 1);
    let short = String::from("\u{4e2d}\u{6587}");
    assert_eq!(count(|| Text::from_utf8(short)), 0);
}

#[test]
fn a_literal_allocates_at_the_first_write() {
    static NAMES: [Text; 2] = [Text::lit("home"), Text::wide(&[0x8bbe, 0x7f6e])];
    assert_eq!(count(|| NAMES.clone()), 0);
    let mut name = NAMES[1].clone();
    assert_eq!(count(|| name.push(Str::lit("..."))), 1);
}
