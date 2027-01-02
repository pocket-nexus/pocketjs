//! The canonical observation text (feature `canon`).
#![cfg(feature = "canon")]

mod support;

use microts::canon::{
    self, Boxed, Canon, List, Nil, Null, ObjectWriter, Own, Undefined, by, to_string,
};
use microts::link::{Holds, Link, Lists};
use microts::{String, Vec, heapless, seq, text, val};
use support::{Item, Row, check};

#[test]
fn canonical_text_equals_the_definition() {
    check(fixture!("canon.tsv"), |row| match row.op.as_str() {
        "canon" => value_text(row).value(),
        "canon.object" => object_text(row.arg(0)).value(),
        op => panic!("unknown operation {op}"),
    });
}

/// Writes argument 0 at every Rust type that holds it; the texts are equal.
fn value_text(row: &Row) -> String {
    let mut texts: Vec<String> = Vec::new();
    macro_rules! at {
        ($($ty:ty),*) => { $(
            if let Some(value) = row.try_arg::<$ty>(0) { texts.push(to_string(&value)); }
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

struct Nested {
    z: bool,
    y: Option<i32>,
}
impl Canon for Nested {
    fn canon(&self, out: &mut String) {
        ObjectWriter::new()
            .field("z", &self.z)
            .field("y", &self.y)
            .finish(out);
    }
}

#[test]
fn a_key_that_is_not_an_identifier_is_quoted() {
    assert_eq!(object_text(4), r#"{"a:1,b":2}"#);
    assert_eq!(object_text(5), "{a:1,b:2}");
}

#[test]
fn a_single_precision_value_has_the_text_of_its_double() {
    assert_eq!(to_string(&0.1f32), "0.10000000149011612");
    assert_eq!(to_string(&0.1f32), to_string(&f64::from(0.1f32)));
    assert_eq!(text::format((&0.1f32,)), "0.1");
}

fn object_text(index: i32) -> String {
    let mut out = String::new();
    let mut object = ObjectWriter::new();
    match index {
        0 => object
            .field("b", &1)
            .field("a", "x")
            .field("list", &[1, 2])
            .field("nested", &Nested { z: true, y: None }),
        1 => {
            let mut center = String::new();
            ObjectWriter::new()
                .field("y", &-0.0f64)
                .field("x", &f64::NAN)
                .finish(&mut center);
            assert_eq!(center, "{x:NaN,y:0}");
            object
                .field("kind", "circle")
                .field("radius", &1.5f32)
                .field("center", &Raw(center))
        }
        2 => object
            .field("\u{ffff}", &1)
            .field("\u{1f600}", &2)
            .field("a-b", &3)
            .field("a10", &4)
            .field("a9", &5)
            .field("A", &6),
        3 => &mut object,
        4 => object.field("a:1,b", &2),
        5 => object.field("a", &1).field("b", &2),
        6 => object
            .field("", &1)
            .field("2x", &2)
            .field("$", &3)
            .field("_1", &4)
            .field("\n\u{1}", &5)
            .field("a b", &6)
            .field("\u{e9}", &7)
            .field("\"", &8)
            .field("x$9_Z", &9),
        _ => panic!("unknown object {index}"),
    }
    .finish(&mut out);
    out
}

/// Text that is canonical already.
struct Raw(String);
impl Canon for Raw {
    fn canon(&self, out: &mut String) {
        out.push_str(&self.0);
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Level {
    Low,
    High,
}
impl val::JsEnum for Level {
    const FIRST: Self = Level::Low;
    fn name(self) -> &'static str {
        if self == Level::Low { "1" } else { "2" }
    }
    fn is_string(self) -> bool {
        false
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Side {
    Left,
}
impl val::JsEnum for Side {
    const FIRST: Self = Side::Left;
    fn name(self) -> &'static str {
        "left"
    }
}
microts::js_enum!(Level, Side);

#[test]
fn literals_tuples_and_containers() {
    assert_eq!(
        to_string(&(Level::High, Side::Left, 1i32, 0.1f32)),
        r#"[2,"left",1,0.10000000149011612]"#
    );
    assert_eq!(to_string(&[Some(1i32), None]), "[1,undefined]");
    let nested = Nested {
        z: false,
        y: Some(1),
    };
    assert_eq!(
        to_string(&(Some(&nested), None::<&i32>)),
        "[{y:1,z:false},undefined]"
    );
    assert_eq!(to_string(&[Some(&"a"), None]), r#"["a",undefined]"#);
    assert_eq!(to_string(&vec![&1i32, &2]), "[1,2]");
    assert_eq!(to_string(&seq::cap_from::<i32, 4>(vec![1, 2])), "[1,2]");
    assert_eq!(to_string(&text::cap_from::<4>("a\"")), r#""a\"""#);
    assert_eq!(to_string(&heapless::Vec::<&str, 2>::new()), "[]");
    let mut out = String::new();
    canon::string(&mut out, "\u{1}\n");
    assert_eq!(out, r#""\u0001\n""#);
}

/// The lists of a type that holds nothing of its own type.
struct NoLinks;
impl Lists for NoLinks {
    fn new() -> Self {
        NoLinks
    }
    fn advance(&mut self) -> bool {
        false
    }
}
impl Holds<i32> for NoLinks {
    fn hollow() -> i32 {
        0
    }
    fn open(_: &mut i32, _: &mut Self) {}
}

#[test]
fn a_writer_says_which_absent_value_an_option_holds() {
    assert_eq!(to_string(&by::<Nil, _>(&())), "null");
    assert_eq!(to_string(&by::<Null<Own>, _>(&None::<i32>)), "null");
    assert_eq!(to_string(&by::<Null<Own>, _>(&Some(1i32))), "1");
    let both: [Option<Option<i32>>; 3] = [Some(Some(1)), Some(None), None];
    assert_eq!(
        to_string(&by::<List<Undefined<Null<Own>>>, _>(&both)),
        "[1,null,undefined]"
    );
    assert_eq!(
        to_string(&by::<(Null<Boxed<Own>>, Own), _>(&(
            Some(Link::<i32, NoLinks>::new(2)),
            true
        ))),
        "[2,true]"
    );
    let mut out = String::new();
    ObjectWriter::new()
        .field("c", &by::<Undefined<Null<Own>>, _>(&both[2]))
        .field("b", &by::<Undefined<Null<Own>>, _>(&both[1]))
        .field("a", &by::<Undefined<Null<Own>>, _>(&both[0]))
        .finish(&mut out);
    assert_eq!(out, "{a:1,b:null}");
}
