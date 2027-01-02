//! `seq` and `val` against the guest implementation of std.

#![allow(
    clippy::unit_arg,
    reason = "the unit result of an operation is its observation"
)]

mod support;

use std::panic::{AssertUnwindSafe, catch_unwind};

use microts::{String, Vec, heapless, seq, val};
use support::{Item, Row, Value, check};

type Cap<const N: usize> = heapless::Vec<i32, N>;

#[test]
fn arrays_equal_the_guest() {
    check(fixture!("seq.tsv"), |row| {
        let int = |index| row.arg::<i32>(index);
        let items = || row.arg::<Vec<i32>>(0);
        match row.op.as_str() {
            "seq.includes" | "seq.indexOf" | "seq.lastIndexOf" => search::<i32>(row)
                .or_else(|| search::<f64>(row))
                .or_else(|| search::<String>(row))
                .or_else(|| search::<Option<i32>>(row))
                .or_else(|| search::<Option<f64>>(row))
                .expect("a searchable array"),
            "val.equals" => equals(row),
            "seq.length" => seq::length(&items()).value(),
            "seq.slice" => seq::slice(&items(), int(1), int(2)).value(),
            "seq.concat" => seq::concat(&items(), &row.arg::<Vec<i32>>(1)).value(),
            "seq.flat" => seq::flat(&row.arg::<Vec<Vec<i32>>>(0)).value(),
            "seq.join" => join(row),
            "seq.filled" => seq::filled(int(0), &int(1)).value(),
            "seq.fillRange" => written(items(), |xs| seq::fill_range(xs, int(1), int(2), &int(3))),
            "seq.fillRect" => written(items(), |xs| {
                seq::fill_rect(xs, int(1), int(2), int(3), int(4), &int(5))
            }),
            "seq.copyRange" => copy_range::<i32>(row)
                .or_else(|| copy_range::<f64>(row))
                .expect("two arrays of one element type"),
            "seq.copyRange:within" => written(items(), |xs| {
                seq::copy_range_within(
                    xs,
                    int(1),
                    int(2),
                    int(3),
                    row.arg::<Option<i32>>(4).as_ref(),
                )
            }),
            "seq.copyRect" => {
                let source: Vec<i32> = row.arg(3);
                written(items(), |xs| {
                    seq::copy_rect(
                        xs,
                        int(1),
                        int(2),
                        &source,
                        int(4),
                        int(5),
                        int(6),
                        int(7),
                        row.arg::<Option<i32>>(8).as_ref(),
                    )
                })
            }
            "seq.copyRect:within" => written(items(), |xs| {
                seq::copy_rect_within(
                    xs,
                    int(1),
                    int(2),
                    int(3),
                    int(4),
                    int(5),
                    int(6),
                    row.arg::<Option<i32>>(7).as_ref(),
                )
            }),
            _ => {
                let (mut vec, mut cap) = (items(), seq::cap_from::<i32, 16>(items()));
                discarded(row, &items);
                let result = mutate(&mut vec, row);
                assert_eq!(mutate(&mut cap, row), result);
                assert_eq!(cap[..], vec[..]);
                Value::List(vec![result, vec.value()])
            }
        }
    });
}

fn search<T: Item + val::JsEq>(row: &Row) -> Option<Value> {
    let (items, value) = (row.try_arg::<Vec<T>>(0)?, row.try_arg::<T>(1)?);
    Some(match row.op.as_str() {
        "seq.includes" => seq::includes(&items, &value).value(),
        "seq.indexOf" => seq::index_of(&items, &value).value(),
        _ => seq::last_index_of(&items, &value).value(),
    })
}

fn copy_range<T: Item + Clone + val::JsEq>(row: &Row) -> Option<Value> {
    let (target, source) = (row.try_arg(0)?, row.try_arg::<Vec<T>>(2)?);
    let (to, from, count) = (row.arg(1), row.arg(3), row.arg(4));
    Some(written(target, |xs| {
        seq::copy_range(
            xs,
            to,
            &source,
            from,
            count,
            row.arg::<Option<T>>(5).as_ref(),
        )
    }))
}

fn join(row: &Row) -> Value {
    let separator: String = row.arg(1);
    if let Some(items) = row.try_arg::<Vec<Option<i32>>>(0) {
        seq::join(&items, &separator).value()
    } else if let Some(items) = row.try_arg::<Vec<f64>>(0) {
        seq::join(&items, &separator).value()
    } else {
        seq::join(&row.arg::<Vec<Option<String>>>(0), &separator).value()
    }
}

/// Compares at every Rust type that holds both operands; the results are equal.
fn equals(row: &Row) -> Value {
    let mut results: Vec<bool> = Vec::new();
    macro_rules! at {
        ($($ty:ty),*) => { $(
            if let (Some(a), Some(b)) = (row.try_arg::<$ty>(0), row.try_arg::<$ty>(1)) {
                results.push(val::equals(&a, &b));
                results.push(val::equals(&[(1, a)], &[(1, b)]));
            }
        )* };
    }
    at!(
        i32,
        i64,
        f64,
        String,
        bool,
        Option<i32>,
        Vec<i32>,
        Vec<f64>,
        Vec<Option<i32>>,
        Vec<Vec<i32>>
    );
    let first = *results.first().expect("a type holds the operands");
    assert!(results.iter().all(|result| *result == first));
    first.value()
}

fn written<T: Item>(mut items: Vec<T>, run: impl FnOnce(&mut [T])) -> Value {
    run(&mut items);
    items.value()
}

fn mutate<B: seq::SeqBuf<Item = i32> + std::ops::DerefMut<Target = [i32]>>(
    target: &mut B,
    row: &Row,
) -> Value {
    let int = |index| row.arg::<i32>(index);
    match row.op.as_str() {
        "seq.push" => seq::push(target, 9).value(),
        "seq.pop" => seq::pop(target).value(),
        "seq.shift" => seq::shift(target).value(),
        "seq.unshift" => seq::unshift(target, 9).value(),
        "seq.insert" => seq::insert(target, int(1), int(2)).value(),
        "seq.removeAt" => seq::remove_at(target, int(1)).value(),
        "seq.removeRange" => seq::remove_range(target, int(1), int(2)).value(),
        "seq.splice" => seq::splice(target, int(1), int(2), row.arg::<Vec<i32>>(3)).value(),
        "seq.clear" => seq::clear(target).value(),
        "seq.truncate" => seq::truncate(target, int(1)).value(),
        "seq.reverse" => seq::reverse(target).value(),
        "seq.swap" => seq::swap(target, int(1), int(2)).value(),
        op => panic!("unknown operation {op}"),
    }
}

/// The forms of `splice` for a statement that drops the removed elements leave the array of
/// the same row behind.
fn discarded(row: &Row, items: &dyn Fn() -> Vec<i32>) {
    let int = |index| row.arg::<i32>(index);
    let added: Vec<i32> = match row.op.as_str() {
        "seq.removeRange" => Vec::new(),
        "seq.splice" => row.arg(3),
        _ => return,
    };
    let (start, count) = (int(1), int(2));
    let mut expected = items();
    seq::splice(&mut expected, start, count, added.clone());
    fn check<B: seq::SeqBuf<Item = i32> + std::ops::Deref<Target = [i32]>>(
        mut target: B,
        expected: &[i32],
        run: impl FnOnce(&mut B),
    ) {
        run(&mut target);
        assert_eq!(target[..], *expected);
    }
    macro_rules! both {
        ($run:expr) => {
            check(items(), &expected, $run);
            check(seq::cap_from::<i32, 16>(items()), &expected, $run);
        };
    }
    both!(|xs| seq::replace_range(xs, start, count, added.clone()));
    if added.is_empty() {
        both!(|xs| seq::drop_range(xs, start, count));
    }
    if added.is_empty() && count == 1 {
        both!(|xs| seq::drop_at(xs, start));
    }
    if let ([value], 0) = (&added[..], count) {
        both!(|xs| seq::put_at(xs, start, *value));
    }
    if start >= items().len() as i32 {
        both!(|xs| seq::append(xs, added.clone()));
    }
}

type Overflow = (&'static str, fn(&mut Cap<3>), [i32; 3]);

/// The guest applies a capacity as `value.slice(0, limit)` after the operation in a release
/// build and throws in a development build.
#[test]
fn a_full_buffer_keeps_the_first_elements_or_traps() {
    let cases: [Overflow; 14] = [
        ("push", |xs| seq::push(xs, 9), [1, 2, 3]),
        ("unshift", |xs| seq::unshift(xs, 9), [9, 1, 2]),
        ("insert inside", |xs| seq::insert(xs, 1, 9), [1, 9, 2]),
        (
            "insert at the last slot",
            |xs| seq::insert(xs, 2, 9),
            [1, 2, 9],
        ),
        ("insert at the end", |xs| seq::insert(xs, 3, 9), [1, 2, 3]),
        (
            "splice drops the tail",
            |xs| assert!(seq::splice(xs, 1, 0, vec![8]).is_empty()),
            [1, 8, 2],
        ),
        (
            "splice drops items and the tail",
            |xs| assert_eq!(seq::splice(xs, 1, 1, vec![7, 8, 9]), [2]),
            [1, 7, 8],
        ),
        (
            "splice at the end",
            |xs| assert!(seq::splice(xs, 3, 1, vec![8]).is_empty()),
            [1, 2, 3],
        ),
        (
            "splice of everything",
            |xs| assert_eq!(seq::splice(xs, 0, 3, vec![6, 7, 8, 9]), [1, 2, 3]),
            [6, 7, 8],
        ),
        ("one item inside", |xs| seq::put_at(xs, -1, 8), [1, 2, 8]),
        ("one item at the end", |xs| seq::put_at(xs, 9, 8), [1, 2, 3]),
        ("items at the end", |xs| seq::append(xs, [8, 9]), [1, 2, 3]),
        (
            "items in the place of one",
            |xs| seq::replace_range(xs, 1, 1, [7, 8]),
            [1, 7, 8],
        ),
        (
            "more items than fit",
            |xs| seq::replace_range(xs, 0, 1, [6, 7, 8, 9]),
            [6, 7, 8],
        ),
    ];
    for (name, run, kept) in cases {
        let mut items: Cap<3> = seq::cap_from(vec![1, 2, 3]);
        let result = catch_unwind(AssertUnwindSafe(|| run(&mut items)));
        assert_eq!(result.is_err(), cfg!(debug_assertions), "{name}");
        assert_eq!(
            items[..],
            if cfg!(debug_assertions) {
                [1, 2, 3]
            } else {
                kept
            },
            "{name}"
        );
    }
    let long = catch_unwind(|| seq::cap_from::<i32, 2>(vec![1, 2, 3]));
    assert_eq!(long.is_err(), cfg!(debug_assertions));
    assert!(long.is_err() || long.is_ok_and(|items| items[..] == [1, 2]));
    let none = catch_unwind(|| {
        let mut items: Cap<0> = heapless::Vec::new();
        seq::unshift(&mut items, 1);
        items.len()
    });
    assert!(none.is_err() || none.is_ok_and(|len| len == 0));
}

/// The elements an operation takes out are dropped, and the others are not.
#[test]
fn removed_elements_are_dropped_once() {
    use std::rc::Rc;
    let counted = Rc::new(());
    let all = || -> Vec<Rc<()>> { (0..5).map(|_| counted.clone()).collect() };
    let mut items = all();
    seq::drop_range(&mut items, 1, 2);
    assert_eq!(Rc::strong_count(&counted), 4);
    seq::drop_at(&mut items, -1);
    assert_eq!(Rc::strong_count(&counted), 3);
    seq::replace_range(&mut items, 0, 1, [counted.clone(), counted.clone()]);
    assert_eq!((items.len(), Rc::strong_count(&counted)), (3, 4));
    let mut cap = seq::cap_from::<_, 8>(all());
    seq::drop_range(&mut cap, 1, 3);
    assert_eq!((cap.len(), Rc::strong_count(&counted)), (2, 6));
}

#[test]
fn capacity_and_relative_index() {
    assert_eq!(seq::capacity(&Cap::<3>::new()), 3);
    assert_eq!(seq::capacity(&heapless::String::<16>::new()), 16);
    assert!(seq::with_capacity::<u8>(5).capacity() >= 5);
    assert_eq!(seq::with_capacity::<u8>(-5).capacity(), 0);
    let items = [0; 4];
    assert_eq!(
        [-9, -1, 0, 3, 9].map(|index| seq::relative_index(&items, index)),
        [0, 3, 0, 3, 4]
    );
}

#[test]
fn a_buffer_becomes_a_plain_array() {
    let items: heapless::Vec<String, 3> = seq::cap_from(vec!["a".into(), "b".into()]);
    assert_eq!(seq::from_cap(items), ["a", "b"]);
    assert!(seq::from_cap(Cap::<0>::new()).is_empty());
}

#[test]
fn a_lent_string_is_found_among_owned_strings() {
    let items: Vec<String> = vec!["a".into(), "b".into()];
    assert!(seq::includes(&items, "b"));
    assert_eq!(seq::index_of(&items, &"c"), -1);
    assert_eq!(seq::index_of(&["x", "y"], &String::from("y")), 1);
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    Idle,
    Busy,
}
impl val::JsEnum for Phase {
    const FIRST: Self = Phase::Idle;
    fn name(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Busy => "busy",
        }
    }
}
microts::js_enum!(Phase);

#[test]
fn an_enum_receives_the_value_traits() {
    assert_eq!(microts::text::enum_name(Phase::Busy), "busy");
    assert_eq!(
        microts::text::format((&Phase::Busy, "-", &[Phase::Idle, Phase::Busy])),
        "busy-idle,busy"
    );
    assert!(val::equals(&Some(Phase::Busy), &Some(Phase::Busy)));
    assert!(!seq::includes(&[Phase::Idle], &Phase::Busy));
    assert_eq!(val::default::<Phase>(), Phase::Idle);
}

#[test]
fn defaults() {
    type Nested = (
        i32,
        f64,
        bool,
        String,
        Option<Phase>,
        Vec<i32>,
        [u8; 40],
        Phase,
        (),
    );
    let value = val::default::<Nested>();
    assert_eq!(
        (value.0, value.1, value.2, value.3.as_str()),
        (0, 0.0, false, "")
    );
    assert_eq!(
        (value.4, value.5.len(), value.6, value.7, value.8),
        (None, 0, [0; 40], Phase::Idle, ())
    );
}

#[test]
fn negative_fill_counts_do_not_clone() {
    struct Loud;
    impl Clone for Loud {
        fn clone(&self) -> Self {
            Loud
        }
    }
    assert!(seq::filled(-3, &Loud).is_empty());
    assert_eq!(seq::filled(3, &Loud).len(), 3);
}
