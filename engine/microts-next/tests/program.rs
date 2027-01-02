//! What generated programs use besides the runtime operations with fixture rows: the sort,
//! traps, moves out of places, grouped format operands.

use std::panic::catch_unwind;

use microts::{String, Vec, heapless, num, seq, text, trap, val};

/// A linear congruential generator: the inputs are the same in every run.
struct Random(u32);
impl Random {
    fn below(&mut self, limit: u32) -> u32 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (self.0 >> 8) % limit
    }
}

#[test]
fn the_sort_is_stable() {
    let mut random = Random(1);
    for len in (0..130).chain([1000]) {
        for range in [1, 3, 1000] {
            // The second part is the position, which tells equal keys apart.
            let items: Vec<(i32, usize)> = (0..len)
                .map(|at| (random.below(range) as i32, at))
                .collect();
            let (mut ours, mut expected) = (items.clone(), items);
            seq::sort_by(&mut ours, |a, b| a.0.wrapping_sub(b.0));
            expected.sort_by_key(|item| item.0);
            assert_eq!(ours, expected, "{len} elements below {range}");
        }
    }
}

#[test]
fn a_comparison_that_is_no_order_keeps_every_element() {
    let mut random = Random(2);
    for len in [2, 19, 20, 21, 64, 501] {
        let mut items: Vec<u32> = (0..len).collect();
        seq::sort_by(&mut items, |_, _| f64::from(random.below(3)) - 1.0);
        items.sort_unstable();
        assert!(items.iter().copied().eq(0..len));
        seq::sort_by(&mut items, |_, _| f64::NAN);
        assert!(items.iter().copied().eq(0..len));
        seq::sort_by(&mut items, |_, _| -1i32);
        seq::sort_by(&mut items, |_, _| 1u8);
        assert_eq!(items.len(), len as usize);
    }
}

#[test]
fn an_index_of_any_integer_type() {
    assert_eq!(seq::position(3i64), 3);
    assert_eq!(seq::position(3u8), 3);
    assert_eq!(seq::position(-1i64), usize::MAX);
    assert_eq!(seq::position(i64::MIN), usize::MAX);
    assert_eq!(
        seq::position(1u64 << 33),
        usize::try_from(1u64 << 33).unwrap_or(usize::MAX)
    );
}

#[test]
fn an_operand_of_any_integer_type() {
    assert_eq!(num::to_i32(7usize), 7);
    assert_eq!(num::to_i32(-7i64), -7);
    assert_eq!(num::to_i32(u32::MAX), i32::MAX);
    assert_eq!(num::to_i32(i64::MIN), i32::MIN);
    assert_eq!(num::to_i32(i32::MIN), i32::MIN);
}

#[test]
fn lent_values_fill_arrays_of_owned_ones() {
    let mut names: Vec<String> = seq::filled(2, "a");
    seq::fill_range(&mut names, 1, 9, "b");
    assert_eq!(names, ["a", "b"]);
    let rows: Vec<Vec<i32>> = seq::filled(2, &[0, 1][..]);
    assert_eq!(rows, [[0, 1], [0, 1]]);
    assert!(seq::filled(-1, &0.5).is_empty());
}

#[test]
fn a_taken_place_keeps_the_default() {
    let mut names: Vec<String> = vec!["a".into()];
    assert_eq!(val::take(&mut names), ["a"]);
    assert!(names.is_empty());
    let mut pair = (1, Some("x"));
    assert_eq!(val::take(&mut pair.1), Some("x"));
    assert_eq!(pair, (1, None));
}

#[test]
fn a_lent_array_equals_an_owned_one() {
    let owned = vec![1, 2];
    assert!(val::equals(&owned[..], &owned));
    assert!(val::equals(&owned, &[1, 2][..]));
    assert!(!val::equals(&owned, &[1][..]));
}

#[test]
fn the_inner_arrays_of_flat() {
    assert_eq!(seq::flat(&[[1, 2], [3, 4]]), [1, 2, 3, 4]);
    let caps: [heapless::Vec<i32, 4>; 2] = [seq::cap_from(vec![1]), seq::cap_from(vec![2, 3])];
    assert_eq!(seq::flat(&caps), [1, 2, 3]);
    assert_eq!(seq::splice(&mut vec![1, 2, 3], 1, 1, [7, 8]), [2]);
}

#[test]
fn operands_in_groups_and_appends() {
    let text = text::format((&1, &text::Group((&"b", &true)), &2.5));
    assert_eq!(text, "1btrue2.5");
    assert!(text.capacity() >= text.len());
    let mut owned = String::from("a");
    text::append(&mut owned, (&1, &"b"));
    assert_eq!(owned, "a1b");
    let mut buffer = text::cap_from::<8>("a");
    text::append(&mut buffer, (&1, &"b"));
    assert_eq!(buffer, "a1b");
}

#[test]
fn a_trap_is_a_panic_with_its_text() {
    let thrown = |message: &'static str| {
        let payload = catch_unwind(|| trap::throw(message)).expect_err("a trap");
        payload.downcast_ref::<String>().cloned()
    };
    assert_eq!(thrown("no job").as_deref(), Some("no job"));
    assert_eq!(thrown("").as_deref(), Some("exception"));
    let payload = catch_unwind(|| trap::stop(trap::Reason::AssertPresent)).expect_err("a trap");
    assert_eq!(
        payload.downcast_ref::<String>().map(String::as_str),
        Some("the asserted value is absent")
    );
}
