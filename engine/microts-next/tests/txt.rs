//! `txt` beyond the results of its operations: storage, literals, keys, the way to the host, the
//! texts of values, and the calls for which JavaScript throws.

use std::collections::{BTreeSet, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};

use microts::coll::Map;
use microts::txt::{self, Cap, Group, JsDisplay, Str, Text, Utf8};
use microts::val::{JsDefault, JsEq};

const HIGH: Str = Str::wide(&[0xd83d]);
const LOW: Str = Str::wide(&[0xde00]);
const MIDDLE: Str = Str::wide(&[0x4e2d]);
/// Units that are all ASCII in wide storage.
const WIDE_AB: Str = Str::wide(&[0x61, 0x62]);

fn utf8(text: Str) -> String {
    txt::utf8(text, &mut String::new()).to_owned()
}
fn shown<T: JsDisplay + ?Sized>(value: &T) -> String {
    utf8(txt::format((value,)).lend())
}

#[test]
fn a_literal_is_a_constant() {
    static TABLE: [(Text, i32); 3] = [
        (Text::lit("home"), 1),
        (Text::wide(&[0x8bbe, 0x7f6e]), 2),
        (Text::EMPTY, 3),
    ];
    const YES: Str = Str::lit("yes");
    assert!(catch_unwind(|| Str::lit("caf\u{e9}")).is_err());
    assert!(catch_unwind(|| Text::lit("\u{80}")).is_err());
    assert_eq!(utf8(TABLE[1].0.lend()), "\u{8bbe}\u{7f6e}");
    assert_eq!((YES.len(), Str::EMPTY.is_empty()), (3, true));
    let mut changed = TABLE[0].0.clone();
    changed.push(HIGH);
    changed.push(LOW);
    assert_eq!(utf8(changed.lend()), "home\u{1f600}");
    assert_eq!(utf8(TABLE[0].0.lend()), "home");
}

#[test]
fn the_width_is_in_no_comparison() {
    let (narrow, wide) = (Str::lit("ab"), WIDE_AB);
    assert_eq!(narrow, wide);
    assert_eq!(narrow.cmp(&wide), std::cmp::Ordering::Equal);
    assert!(Str::lit("aa") < wide && wide < Str::lit("abc") && wide < Str::lit("b"));
    let hashed: HashSet<Str> = [narrow, wide, MIDDLE].into();
    assert_eq!(hashed.len(), 2);
    let owned: HashSet<Text> = [narrow.to_text(), wide.to_text()].into();
    assert_eq!(owned.len(), 1);
    let ordered: BTreeSet<Str> = [narrow, LOW, HIGH, wide, Str::wide(&[0xe000])].into();
    let ordered: Vec<Str> = ordered.into_iter().collect();
    assert_eq!(ordered, [narrow, HIGH, LOW, Str::wide(&[0xe000])]);
    assert!(narrow.to_text().js_eq(&wide) && !narrow.to_text().js_eq(&HIGH));
    assert!(Text::js_default().js_eq(&Str::js_default()));
}

/// The table takes an argument of either width, and two halves are two keys.
#[test]
fn a_text_is_a_key() {
    let mut map: Map<Text, i32> = Map::new();
    for (value, key) in [Str::lit("ab"), HIGH, LOW, Str::EMPTY]
        .into_iter()
        .enumerate()
    {
        map.set(key, value as i32);
    }
    map.set(WIDE_AB, 10);
    map.set_owned(txt::format((&HIGH, &LOW)), 20);
    assert_eq!(map.keys.size(), 5);
    let value = |key| map.keys.find(key).map(|at| map.vals[at]);
    assert_eq!(value(Str::lit("ab")), Some(10));
    assert_eq!((value(HIGH), value(LOW)), (Some(1), Some(2)));
    assert_eq!(value(Str::wide(&[0xd83d, 0xde00])), Some(20));
    assert_eq!(value(MIDDLE), None);
    let keys: Vec<Str> = map.iter().map(|(key, _)| key.lend()).collect();
    assert_eq!(keys[..4], [Str::lit("ab"), HIGH, LOW, Str::EMPTY]);
}

#[test]
fn halves_of_two_parts_are_one_character_of_the_host() {
    let mut scratch = String::new();
    let mut line = |parts: &[Str]| {
        scratch.clear();
        let mut out = Utf8::new(&mut scratch);
        for part in parts {
            txt::Sink::text(&mut out, *part);
        }
        out.finish();
        scratch.clone()
    };
    assert_eq!(line(&[HIGH, LOW]), "\u{1f600}");
    assert_eq!(line(&[HIGH, Str::EMPTY, Str::wide(&[]), LOW]), "\u{1f600}");
    assert_eq!(line(&[HIGH]), "\u{fffd}");
    assert_eq!(line(&[HIGH, Str::lit("a"), LOW]), "\u{fffd}a\u{fffd}");
    assert_eq!(line(&[LOW, HIGH]), "\u{fffd}\u{fffd}");
    assert_eq!(line(&[HIGH, HIGH, LOW, LOW]), "\u{fffd}\u{1f600}\u{fffd}");
    assert_eq!(
        line(&[HIGH, Str::wide(&[0xde00, 0xd83d]), LOW]),
        "\u{1f600}\u{1f600}"
    );
    // A long part is measured before it is written.
    let long = Str::wide(&[0x4e2d; 100]).to_text();
    assert_eq!(line(&[HIGH, long.lend()]).chars().count(), 101);
}

#[test]
fn a_template_of_the_host_takes_literals_in_utf8() {
    let mut scratch = String::from("before");
    let name = Text::from("\u{6e29}\u{5ea6}");
    assert_eq!(
        txt::line(
            &mut scratch,
            (&name, "\u{ff1a}", &-3, "\u{2103}", &1.5, &None::<i32>)
        ),
        "\u{6e29}\u{5ea6}\u{ff1a}-3\u{2103}1.5undefined"
    );
    assert_eq!(
        txt::line(&mut scratch, (&HIGH, "", &LOW, &HIGH, &0)),
        "\u{1f600}\u{fffd}0"
    );
    // The same parts make a text of the program.
    let text = txt::format((&name, "\u{ff1a}", &-3, "%"));
    assert_eq!(utf8(text.lend()), "\u{6e29}\u{5ea6}\u{ff1a}-3%");
}

#[test]
fn a_result_of_the_host_keeps_its_storage() {
    let ascii = String::from("sensor");
    let at = ascii.as_ptr();
    let text = Text::from_utf8(ascii);
    let mut scratch = String::new();
    assert_eq!(txt::utf8(text.lend(), &mut scratch).as_ptr(), at);
    for source in [
        "",
        "a",
        "\u{e9}",
        "\u{1f600}",
        "\u{1f600}b",
        "ab\u{4e2d}\u{1f600}",
    ] {
        assert_eq!(utf8(Text::from_utf8(source.to_owned()).lend()), source);
        assert_eq!(Text::from(source), Text::from_utf8(source.to_owned()));
    }
}

/// An enum as the compiler emits it, and a type that forwards to the value it holds.
#[derive(Clone, Copy)]
enum Phase {
    Idle,
    Running,
}
impl JsDisplay for Phase {
    type Ready<'a> = Str<'static>;
    fn ready(&self) -> Str<'static> {
        match self {
            Phase::Idle => const { Str::lit("idle") },
            Phase::Running => const { Str::wide(&[0x8fd0, 0x884c]) },
        }
    }
}
struct Celsius(f64);
impl JsDisplay for Celsius {
    type Ready<'a> = <f64 as JsDisplay>::Ready<'a>;
    fn ready(&self) -> Self::Ready<'_> {
        self.0.ready()
    }
}

#[test]
fn values_have_the_text_of_javascript() {
    assert_eq!(shown(&[1, -2, 3]), "1,-2,3");
    assert_eq!(shown(&vec![Some(1), None, Some(3)]), "1,,3");
    assert_eq!(shown(&None::<i32>), "undefined");
    assert_eq!(shown(&[None::<i32>]), "");
    assert_eq!(shown(&()), "undefined");
    assert_eq!(shown(&vec![vec![1, 2], vec![], vec![3]]), "1,2,,3");
    assert_eq!(shown(&[true, false]), "true,false");
    assert_eq!(
        shown(&(1, None::<i32>, Str::lit("a"), (2.5, ()))),
        "1,,a,2.5,"
    );
    assert_eq!(shown(&Some(Some(Phase::Running))), "\u{8fd0}\u{884c}");
    assert_eq!(
        shown(&[Phase::Idle, Phase::Running]),
        "idle,\u{8fd0}\u{884c}"
    );
    assert_eq!(shown(&[Celsius(-0.0), Celsius(21.5)]), "0,21.5");
    let more = Group((&1, &Str::lit("b"), &Group((&HIGH, &LOW))));
    assert_eq!(shown(&more), "1b\u{1f600}");
}

/// The guest holds an `f32` in a double; here it has the shortest text of its own type, also where
/// neighbours are more than one apart.
#[test]
fn a_single_has_its_own_shortest_text() {
    for value in [
        0.1f32,
        16_777_215.0,
        16_777_216.0,
        2_147_483_520.0,
        -33_554_432.0,
        1e21,
        f32::NAN,
    ] {
        assert_eq!(
            shown(&value),
            utf8(Text::from(microts::text::format((&value,)).as_str()).lend())
        );
    }
    assert_eq!(shown(&2_147_483_520.0f32), "2147483500");
}

#[test]
fn the_digits_of_every_integer_type() {
    assert_eq!(shown(&i32::MIN), i32::MIN.to_string());
    assert_eq!(shown(&u32::MAX), u32::MAX.to_string());
    assert_eq!(shown(&i8::MIN), "-128");
    for value in [
        0,
        9,
        10,
        4_294_967_295,
        4_294_967_296,
        99_999_999_999,
        u64::MAX,
    ] {
        assert_eq!(shown(&value), value.to_string());
        let negative = (value >> 1) as i64;
        assert_eq!(shown(&-negative), (-negative).to_string());
    }
    assert_eq!(shown(&i64::MIN), i64::MIN.to_string());
    assert_eq!(shown(&12usize), "12");
}

/// JavaScript: each of these throws a `RangeError`.
#[test]
fn arguments_javascript_rejects_stop() {
    for count in [-1, i32::MIN] {
        assert!(catch_unwind(|| txt::repeat(MIDDLE, count)).is_err());
    }
    for count in [-1.0, -1e300, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(catch_unwind(|| txt::repeat(Str::EMPTY, count)).is_err());
        assert!(catch_unwind(|| txt::repeat(MIDDLE, count as f32)).is_err());
    }
    for digits in [-1, 101] {
        assert!(catch_unwind(|| txt::to_fixed(1.5f64, digits)).is_err());
    }
    for radix in [0, 1, 37] {
        assert!(catch_unwind(|| txt::from_int_radix(10, radix)).is_err());
    }
    // An empty text repeats without work.
    assert_eq!(txt::repeat(Str::EMPTY, i32::MAX), Str::EMPTY);
    assert_eq!(txt::repeat(Str::EMPTY, 1e300), Str::EMPTY);
}

/// JavaScript: each of these throws a `RangeError`, because the longest text has 2^31 - 1 units.
/// The stop comes before the storage is made, so none of them takes memory.
#[test]
fn a_text_has_at_most_as_many_units_as_an_i32_counts() {
    fn stops(name: &str, make: impl FnOnce() -> Text) {
        assert!(catch_unwind(AssertUnwindSafe(make)).is_err(), "{name}");
    }
    stops("repeat", || txt::repeat(Str::lit("ab"), 1 << 30));
    for part in [Str::lit("ab"), WIDE_AB, MIDDLE] {
        // A `number` above the values of an `i32` is not the largest of them.
        for count in [2f64.powi(31), 2f64.powi(32), 1e300] {
            stops("repeat", || txt::repeat(part, count));
            stops("padStart", || txt::pad_start(part, count, MIDDLE));
            stops("padEnd", || txt::pad_end(part, count, part));
        }
        // Without a filler the length is not reached.
        assert_eq!(txt::pad_start(part, f64::INFINITY, Str::EMPTY), part);
    }

    // 4096 parts of 2^20 units are 2^32 units, one more than 32 bits count.
    let (narrow, wide) = ("a".repeat(1 << 20), vec![0x4e2d; 1 << 20]);
    for part in [Str::lit(&narrow), Str::wide(&wide)] {
        let parts = vec![part; 1 << 12];
        stops("join", || txt::join(&parts, Str::EMPTY));
        stops("format", || txt::format((&parts[..],)));
        for first in [Str::lit("a"), Str::lit("ab"), MIDDLE, Str::wide(&wide[..9])] {
            let mut text = first.to_text();
            stops("append", || {
                txt::append(&mut text, (&parts[..],));
                Text::EMPTY
            });
            assert_eq!(text, first);
        }
        // The text in front of each match: 0 + 1 + … + 2^16 units.
        let text = part.part(0, (1 << 16) + 1);
        stops("replaceAll", || {
            txt::replace_all(text, part.part(0, 1), Str::lit("$`"))
        });
    }
}

/// The steps of a text past its longest length, for a part that is pushed. It takes 4 GB, so it
/// runs when the environment variable `MICROTS_TXT_LARGE` is set.
#[test]
fn a_push_stops_at_the_longest_text() {
    if std::env::var_os("MICROTS_TXT_LARGE").is_none() {
        return;
    }
    for part in [Str::lit("a"), MIDDLE] {
        let mut text = txt::repeat(part, i32::MAX);
        text.push(Str::EMPTY);
        for more in [Str::lit("b"), MIDDLE] {
            assert!(catch_unwind(AssertUnwindSafe(|| text.push(more))).is_err());
            assert_eq!(txt::length(text.lend()), i32::MAX);
        }
        assert_eq!(txt::at(text.lend(), -1), Some(part));
    }
}

#[test]
fn a_capacity_counts_units() {
    let mut name: Cap<4> = txt::cap_from(Str::wide(&[0x4e2d, 0xd83d, 0xde00]));
    assert_eq!((size_of::<Cap<4>>(), name.lend().len()), (10, 3));
    txt::append(&mut name, (&7,));
    assert_eq!(utf8(name.lend()), "\u{4e2d}\u{1f600}7");
    assert_eq!(name.clone(), name);
    assert!(name.js_eq(&name.lend()) && !name.js_eq(&Cap::<9>::new()));
    assert_eq!(shown(&[name]), "\u{4e2d}\u{1f600}7");

    // A development build stops; a release build keeps the prefix, never a cut character, and
    // drops the parts behind the cut.
    let cut = |text: Str<'static>, parts: Str<'static>| {
        catch_unwind(move || {
            let mut out: Cap<2> = txt::cap_from(text);
            txt::append(&mut out, (&parts, &Str::lit("z")));
            utf8(out.lend())
        })
    };
    let results = [
        (cut(Str::lit("a"), Str::wide(&[0xd83d, 0xde00])), "a"),
        (cut(Str::lit("abc"), Str::EMPTY), "ab"),
        (cut(Str::lit("ab"), MIDDLE), "ab"),
    ];
    for (result, kept) in results {
        if cfg!(debug_assertions) {
            assert!(result.is_err(), "{kept}");
        } else {
            assert_eq!(result.expect("a release build returns"), kept);
        }
    }
}

/// The ranges that the case mapping passes over, and every other character, against the mapping of
/// `core` itself.
#[test]
fn every_character_has_the_case_of_the_standard_library() {
    let mut buffer = [0; 2];
    for character in '\u{0}'..=char::MAX {
        let text = Str::wide(character.encode_utf16(&mut buffer));
        let upper: Vec<u16> = character
            .to_uppercase()
            .collect::<String>()
            .encode_utf16()
            .collect();
        let lower = character.to_string().to_lowercase();
        let lower: Vec<u16> = lower.encode_utf16().collect();
        assert_eq!(txt::to_upper_case(text), Str::wide(&upper), "{character:?}");
        assert_eq!(txt::to_lower_case(text), Str::wide(&lower), "{character:?}");
    }
}

#[test]
fn a_length_has_more_than_sixteen_bits() {
    const UNITS: usize = 70_000;
    let units = vec![0x4e2d; UNITS];
    let mut text = Str::wide(&units).to_text();
    assert_eq!(text.lend(), Str::wide(&units));
    txt::append(&mut text, (&7,));
    assert_eq!(text.lend().len(), UNITS + 1);
    assert_eq!(txt::unit(text.lend(), 70_000), 0x37);
}

#[test]
fn a_text_prints_its_halves() {
    let text = txt::format((&Str::lit("a\n"), &HIGH, &MIDDLE, &HIGH, &LOW));
    assert_eq!(format!("{text:?}"), "\"a\\n\\u{d83d}\u{4e2d}\u{1f600}\"");
    assert_eq!(
        format!("{:?}", txt::cap_from::<1>(Str::lit("\""))),
        "\"\\\"\""
    );
}
