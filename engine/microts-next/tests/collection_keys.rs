//! The key types of `coll`: which keys are equal, which number a lookup finds, and the names and
//! the order of properties.

use std::cell::Cell;
use std::cmp::Ordering;

use microts::coll::{Fixed, Key, Map, NarrowKey, PropertyKey, Set, property_name};
use microts::{String, Vec};

thread_local! {
    static COPIES: Cell<u32> = const { Cell::new(0) };
}

/// A string key that counts how often a table copies one.
struct Name(String);
impl Key for Name {
    type Lent<'a> = &'a str;
    fn store(lent: &str) -> Self {
        COPIES.set(COPIES.get() + 1);
        Name(lent.into())
    }
    fn adopt(self) -> Self {
        self
    }
    fn lend(&self) -> &str {
        &self.0
    }
    fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering {
        move |stored| stored.0.as_str().cmp(lent)
    }
}

#[test]
fn zero_and_nan_are_one_key_each() {
    let mut s = Set::<f64>::new();
    s.add(-0.0);
    s.add(0.0);
    s.add(f64::NAN);
    s.add(-f64::NAN);
    s.add(f64::from_bits(0x7ff0_0000_0000_0001));
    assert_eq!(s.keys.size(), 2);
    assert!(s.keys.items()[0].is_sign_positive());
    let mut s = Set::<f32, Fixed>::new();
    s.add(-0.0);
    s.add(f32::NAN);
    s.add(-f32::NAN);
    assert!(s.keys.items()[0].is_sign_positive() && s.keys.size() == 2);
}

/// A lookup argument is compared and not stored.
#[test]
fn a_number_outside_the_key_type_is_absent() {
    assert_eq!(i32::exact(0.5), None);
    assert_eq!(i32::exact(2_147_483_648.0), None);
    assert_eq!(i32::exact(-2_147_483_648.0), Some(i32::MIN));
    assert_eq!(i32::exact(f64::NAN), None);
    assert_eq!(i32::exact(-0.0), Some(0));
    assert_eq!(
        (u8::exact(300.0), u8::exact(-1.0), u8::exact(255.0)),
        (None, None, Some(255))
    );
    assert_eq!(u32::exact(f64::INFINITY), None);
    assert_eq!((f32::exact(0.1), f32::exact(0.5)), (None, Some(0.5)));
    assert!(f32::exact(f64::NAN).is_some_and(f32::is_nan));
    assert_eq!(f32::exact(f64::INFINITY), Some(f32::INFINITY));
    assert_eq!(f32::exact(1e300), None);

    let m = {
        let mut m = Map::<i64, f64>::new();
        m.set(-3, 1.0);
        m
    };
    assert!(i64::exact(0.5).is_none() && i64::exact(-3.0).is_some_and(|key| m.keys.has(key)));
    assert_eq!(i64::exact(-0.0), Some(0));
    assert_eq!(
        i64::exact(-9_223_372_036_854_775_808.0),
        Some(i64::MIN),
        "the least value has an exact double"
    );
    // The conversion saturates to a value whose double is the argument.
    assert_eq!(i64::exact(9_223_372_036_854_775_808.0), None);
    assert_eq!(u64::exact(18_446_744_073_709_551_616.0), None);
    assert_eq!(
        u64::exact(9_007_199_254_740_992.0),
        Some(9_007_199_254_740_992)
    );
    for x in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1e300, 1e300] {
        assert_eq!((i64::exact(x), u64::exact(x)), (None, None), "{x}");
    }
    assert_eq!(u64::exact(-1.0), None);
}

#[test]
fn the_names_of_properties() {
    assert_eq!(property_name(-0.0), "0");
    assert_eq!(property_name(1e21), "1e+21");
    assert_eq!(property_name(-1.234_567_890_123_456_7e-100).len(), 24);
    assert_eq!(property_name(f64::MIN), "-1.7976931348623157e+308");
    assert_eq!(property_name(-5e-324), "-5e-324");
    assert_eq!(property_name(f64::NEG_INFINITY), "-Infinity");
    assert_eq!(property_name(i64::MIN), "-9223372036854775808");
    assert_eq!(property_name(u64::MAX), "18446744073709551615");
    assert_eq!(property_name(0u8), "0");
    assert_eq!(property_name(-10i32), "-10");
    let index = |text: &str| String::from(text).is_array_index();
    assert!(index("0") && index("10") && index("4294967294"));
    for text in [
        "",
        "01",
        "00",
        "-0",
        "-1",
        "1.5",
        "4294967295",
        "42949672940",
        " 1",
        "1 ",
        "\u{661}",
    ] {
        assert!(!index(text), "{text}");
    }
    // Longer digit texts, two of which are 0 and 1 modulo 2^64.
    for text in [
        "18446744073709551616",
        "18446744073709551617",
        "99999999999999999999",
        "340282366920938463463374607431768211456",
        "9999999999999999999999999999999999999999",
    ] {
        assert!(!index(text), "{text}");
    }
}

/// ```ts
/// const x: f32 = 0.1;
/// o[x]; o["0.1"]; o[`${x}`];
/// ```
#[test]
fn a_declared_single_names_the_property_of_its_text() {
    let x = 0.1f32;
    let mut o = Map::<String, f64>::new();
    o.set("0.1", 1.0);
    assert_eq!(o.keys.find(&property_name(x)), Some(0));
    assert_eq!(property_name(-0.0f32), "0");
    // A `number` held as a single has the text of its double.
    assert_eq!(property_name(f64::from(x)), "0.10000000149011612");
    let mut bits = 0u32;
    loop {
        let x = f32::from_bits(bits);
        assert_eq!(property_name(x).as_str(), microts::text::format((&x,)));
        let Some(next) = bits.checked_add(0x0001_2345) else {
            break;
        };
        bits = next;
    }
}

/// A key is an array index by its value exactly when its name is one by its text.
#[test]
fn a_number_is_an_array_index_by_its_text() {
    fn check<K: PropertyKey>(keys: impl IntoIterator<Item = K>) {
        let (mut indices, mut others) = (0, 0);
        for key in keys {
            let name = key.name();
            assert_eq!(key.is_array_index(), name.is_array_index(), "{name}");
            *(if name.is_array_index() {
                &mut indices
            } else {
                &mut others
            }) += 1;
        }
        assert!(indices > 0 && (others > 0 || size_of::<K>() < 4));
    }
    const END: i64 = u32::MAX as i64;
    check(i8::MIN..=i8::MAX);
    check([i16::MIN, -256, -1, 0, 1, i16::MAX]);
    check([i32::MIN, -1, 0, 1, i32::MAX]);
    check([i64::MIN, -END, -1, 0, END - 1, END, END + 1, i64::MAX]);
    check(u8::MIN..=u8::MAX);
    check([0, 1, u16::MAX]);
    check([0, 1, u32::MAX - 1, u32::MAX]);
    check([0, END as u64 - 1, END as u64, END as u64 + 1, u64::MAX]);
    let whole = [0.0, -0.0, 1.0, -1.0, 1.5, 4_294_967_294.0, 4_294_967_294.5];
    let beyond = [4_294_967_295.0, 4_294_967_296.0, 1e21, f64::NAN];
    check(whole.into_iter().chain(beyond));
    check([f64::INFINITY, f64::NEG_INFINITY, f64::MIN_POSITIVE, 7.0]);
    // The singles next to 2^32, and the largest whole ones with a fraction beside them.
    check([
        0.0,
        -0.0,
        0.1,
        -1.0,
        8_388_607.5,
        8_388_607.0,
        4_294_967_040.0,
    ]);
    check([
        4_294_967_296.0,
        4_294_967_808.0,
        1e21,
        f32::NAN,
        f32::INFINITY,
        1.0,
    ]);
}

/// ```ts
/// function seen(k: string | undefined) { return m.has(k); }
/// m.set(k, (m.get(k) ?? 0) + 1);
/// ```
/// The absence is a key. A search lends the text, and a present key is not copied.
#[test]
fn an_optional_key_is_lent_as_an_option() {
    COPIES.set(0);
    let mut m = Map::<Option<Name>, f64>::new();
    for k in [Some("b"), None, Some(""), Some("b"), None, Some("a")] {
        let seat = m.keys.seek(k);
        let n = seat.as_ref().map_or(0.0, |at| m.vals[*at]);
        m.put(seat, k, n + 1.0);
    }
    let entries: Vec<_> = m.iter().map(|(k, n)| (k.lend(), *n)).collect();
    assert_eq!(
        entries,
        [
            (Some("b"), 2.0),
            (None, 2.0),
            (Some(""), 1.0),
            (Some("a"), 1.0)
        ]
    );
    assert_eq!(COPIES.get(), 3);
    m.set_owned(Some(Name("aa".into())), 5.0);
    assert_eq!(COPIES.get(), 3, "an owned key moves");
    assert!(m.delete(None) && !m.keys.has(None) && m.keys.has(Some("aa")));

    // `string | null | undefined`: two absences are two keys.
    let mut s = Set::<Option<Option<String>>>::new();
    for k in [None, Some(None), Some(Some("x")), Some(None), None] {
        s.add(k);
    }
    assert_eq!(s.keys.items(), [None, Some(None), Some(Some("x".into()))]);

    // The key inside keeps its rules.
    let mut s = Set::<Option<f64>>::new();
    s.add_owned(Some(-0.0));
    s.add(Some(f64::NAN));
    assert!(s.keys.has(Some(0.0)) && s.keys.has(Some(-f64::NAN)) && !s.keys.has(None));
    assert!(s.keys.items()[0].is_some_and(f64::is_sign_positive));
}

/// `` m.set(`k${i}`, i) ``: a computed key moves into its place of the order.
#[test]
fn an_owned_key_is_found_wherever_it_belongs() {
    let mut m = Map::<String, usize>::new();
    let mut s = Set::<f64>::new();
    let order = [5, 2, 8, 0, 9, 1, 7, 3, 6, 4];
    for i in order {
        assert_eq!(m.set_owned(format!("k{i}"), i), m.vals.len() - 1);
        s.add_owned(i as f64);
    }
    for (at, i) in order.into_iter().enumerate() {
        assert_eq!(m.keys.find(&format!("k{i}")), Some(at));
        assert_eq!(s.keys.find(i as f64), Some(at));
        assert_eq!(m.set_owned(format!("k{i}"), i + 1), at);
        assert_eq!(s.add_owned(i as f64), at);
    }
    assert_eq!((m.keys.size(), s.keys.size()), (10, 10));
    s.add_owned(-f64::NAN);
    assert_eq!(s.keys.find(f64::NAN), Some(10));
}
