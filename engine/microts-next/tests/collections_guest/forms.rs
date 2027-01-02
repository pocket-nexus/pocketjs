//! What the replay runs a program on: the modes of a table, the key types, and the shapes `Map`,
//! `Set` and record.

use std::fmt::Debug;

use microts::coll::{
    Fixed, Key, Keys, Map, Mode, NarrowKey, Pinned, PropertyKey, Set, Walk, Walked, property_name,
};
use microts::val::JsDefault;

/// The value of an entry, with storage to drop.
#[derive(Clone, Debug)]
pub struct Cell {
    pub n: i32,
    pub text: String,
}
impl Cell {
    pub fn new(n: i32) -> Self {
        Cell {
            n,
            text: format!("cell {n}"),
        }
    }
}
/// A value that no program of the fixture writes: a read of a place that was taken shows it.
impl JsDefault for Cell {
    fn js_default() -> Self {
        Cell::new(i32::MIN)
    }
}

pub type Outcome = Result<(), String>;

pub fn expect<T: PartialEq + Debug>(what: &str, actual: T, expected: T) -> Outcome {
    if actual == expected {
        return Ok(());
    }
    Err(format!("{what} is {actual:?}, JavaScript has {expected:?}"))
}

/// How a program of each mode runs a loop and uses a name.
pub trait Form: Mode {
    type Loop;
    fn open<K>(keys: &mut Keys<K, Self>) -> Self::Loop
    where
        Self: Sized;
    fn step<K>(keys: &mut Keys<K, Self>, walk: &mut Self::Loop) -> Option<usize>
    where
        Self: Sized;
    fn close<K>(keys: &mut Keys<K, Self>, walk: Self::Loop)
    where
        Self: Sized;
    fn pin<K>(keys: &mut Keys<K, Self>)
    where
        Self: Sized;
    fn unpin<K>(map: &mut Map<K, Cell, Self>)
    where
        Self: Sized;
    fn unpin_take<K>(map: &mut Map<K, Cell, Self>, at: usize) -> Cell
    where
        Self: Sized;
    fn unpin_set<K>(set: &mut Set<K, Self>)
    where
        Self: Sized;
    /// Removal by position. A mode without pins returns the entry.
    fn remove<K>(map: &mut Map<K, Cell, Self>, at: usize) -> Option<Cell>
    where
        Self: Sized;
}

impl Form for Fixed {
    type Loop = usize;
    fn open<K>(_: &mut Keys<K, Self>) -> usize {
        0
    }
    fn step<K>(keys: &mut Keys<K, Self>, from: &mut usize) -> Option<usize> {
        let at = keys.next(*from);
        *from = at.map_or(usize::MAX, |at| at + 1);
        at
    }
    fn close<K>(_: &mut Keys<K, Self>, _: usize) {}
    fn pin<K>(_: &mut Keys<K, Self>) {
        unreachable!("a name in a fixed table")
    }
    fn unpin<K>(_: &mut Map<K, Cell, Self>) {}
    fn unpin_take<K>(_: &mut Map<K, Cell, Self>, _: usize) -> Cell {
        unreachable!("a name in a fixed table")
    }
    fn unpin_set<K>(_: &mut Set<K, Self>) {}
    fn remove<K>(map: &mut Map<K, Cell, Self>, at: usize) -> Option<Cell> {
        Some(map.take(at).1)
    }
}

impl Form for Walked {
    type Loop = Walk;
    fn open<K>(keys: &mut Keys<K, Self>) -> Walk {
        keys.open()
    }
    fn step<K>(keys: &mut Keys<K, Self>, walk: &mut Walk) -> Option<usize> {
        keys.step(*walk)
    }
    fn close<K>(keys: &mut Keys<K, Self>, walk: Walk) {
        keys.close(walk);
    }
    fn pin<K>(_: &mut Keys<K, Self>) {
        unreachable!("a name in a walked table")
    }
    fn unpin<K>(_: &mut Map<K, Cell, Self>) {}
    fn unpin_take<K>(_: &mut Map<K, Cell, Self>, _: usize) -> Cell {
        unreachable!("a name in a walked table")
    }
    fn unpin_set<K>(_: &mut Set<K, Self>) {}
    fn remove<K>(map: &mut Map<K, Cell, Self>, at: usize) -> Option<Cell> {
        Some(map.take(at).1)
    }
}

impl Form for Pinned {
    type Loop = Walk;
    fn open<K>(keys: &mut Keys<K, Self>) -> Walk {
        keys.open()
    }
    fn step<K>(keys: &mut Keys<K, Self>, walk: &mut Walk) -> Option<usize> {
        keys.step(*walk)
    }
    fn close<K>(keys: &mut Keys<K, Self>, walk: Walk) {
        keys.close(walk);
    }
    fn pin<K>(keys: &mut Keys<K, Self>) {
        keys.pin();
    }
    fn unpin<K>(map: &mut Map<K, Cell, Self>) {
        map.unpin();
    }
    fn unpin_take<K>(map: &mut Map<K, Cell, Self>, at: usize) -> Cell {
        map.unpin_take(at)
    }
    fn unpin_set<K>(set: &mut Set<K, Self>) {
        set.unpin();
    }
    fn remove<K>(map: &mut Map<K, Cell, Self>, at: usize) -> Option<Cell> {
        map.remove(at);
        None
    }
}

/// The key types of the fixture.
pub trait Sample: Key + Clone + Debug {
    fn parse(text: &str) -> Self;
    /// The key as an operation receives it at a turn of the program: NaN has many bit patterns,
    /// and the processor chooses the one of a result.
    fn given(&self, _turn: usize) -> Self {
        self.clone()
    }
    /// The bits, so that -0 is not 0 and NaN is NaN.
    fn same(&self, other: &Self) -> bool;
    /// `has(x)` of any number, for the types that do not hold every number.
    fn has_number<M: Mode>(_: &Keys<Self, M>, _: f64) -> bool {
        unreachable!("a lookup by number")
    }
}

macro_rules! sample {
    ($($ty:ty: $text:ident => $parse:expr, $a:ident $b:ident => $same:expr $(, $narrow:ident)? $(, [nan $bits:ty])?;)*) => { $(
        impl Sample for $ty {
            fn parse($text: &str) -> Self { $parse }
            fn same(&self, other: &Self) -> bool { let ($a, $b) = (self, other); $same }
            $(fn given(&self, turn: usize) -> Self {
                if !self.is_nan() {
                    return *self;
                }
                let sign = (turn as $bits & 1) << (<$bits>::BITS - 1);
                <$ty>::from_bits(self.to_bits() | sign | (turn as $bits >> 1 & 7))
            })?
            $(fn has_number<M: Mode>(keys: &Keys<Self, M>, x: f64) -> bool {
                <$ty as $narrow>::exact(x).is_some_and(|key| keys.has(key))
            })?
        }
    )* };
}
sample! {
    String: text => unescape(text), a b => a == b;
    bool: text => text == "true", a b => a == b;
    f64: text => number(text), a b => a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()), [nan u64];
    f32: text => number(text) as f32, a b => a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()), NarrowKey, [nan u32];
    i8: text => number(text) as i8, a b => a == b, NarrowKey;
    i16: text => number(text) as i16, a b => a == b, NarrowKey;
    i32: text => number(text) as i32, a b => a == b, NarrowKey;
    i64: text => number(text) as i64, a b => a == b, NarrowKey;
    u8: text => number(text) as u8, a b => a == b, NarrowKey;
    u16: text => number(text) as u16, a b => a == b, NarrowKey;
    u32: text => number(text) as u32, a b => a == b, NarrowKey;
    u64: text => number(text) as u64, a b => a == b, NarrowKey;
}

/// A key that can be `null`, which the file writes as `?`.
impl<K: Sample> Sample for Option<K> {
    fn parse(text: &str) -> Self {
        (text != "?").then(|| K::parse(text))
    }
    fn given(&self, turn: usize) -> Self {
        self.as_ref().map(|key| key.given(turn))
    }
    fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Some(a), Some(b)) => a.same(b),
            (a, b) => a.is_none() && b.is_none(),
        }
    }
}

pub fn number(text: &str) -> f64 {
    text.parse().unwrap_or_else(|_| panic!("the number {text}"))
}
pub fn unescape(text: &str) -> String {
    let mut parts = text.split("\\u{");
    let mut out = parts.next().unwrap_or("").to_owned();
    for part in parts {
        let (code, rest) = part.split_once('}').expect("an escape is closed");
        let code = u32::from_str_radix(code, 16).expect("an escape is hexadecimal");
        out.push(char::from_u32(code).expect("an escape is a scalar value"));
        out.push_str(rest);
    }
    out
}

/// What the program does with a collection of one shape. A set and a record differ from a map in
/// the operations the generated code calls.
pub trait Shape<K: Sample> {
    fn entries<M: Form>(map: &Map<K, Cell, M>) -> Vec<(K, Option<i32>)>;
    /// The keys a loop visits and the program tests at their turn, for the loop that has a
    /// snapshot.
    fn snapshot<M: Form>(_: &Map<K, Cell, M>) -> Option<Vec<K>> {
        None
    }
    const VALUES: bool = true;
    fn by_name<M: Form>(_: &Map<K, Cell, M>, _: f64) -> Option<usize> {
        unreachable!("a property by number")
    }
    fn set_by_name<M: Form>(_: &mut Map<K, Cell, M>, _: f64, _: Cell) -> usize {
        unreachable!("a property by number")
    }
    fn names<M: Form>(_: &Map<K, Cell, M>) -> Vec<String> {
        Vec::new()
    }
}

pub struct AsMap;
impl<K: Sample> Shape<K> for AsMap {
    fn entries<M: Form>(map: &Map<K, Cell, M>) -> Vec<(K, Option<i32>)> {
        map.iter()
            .map(|(key, cell)| (key.clone(), Some(cell.n)))
            .collect()
    }
}

/// The key column of a map is the column of a set. The operations of the two types agree: see
/// `check`.
pub struct AsSet;
impl<K: Sample> Shape<K> for AsSet {
    const VALUES: bool = false;
    fn entries<M: Form>(map: &Map<K, Cell, M>) -> Vec<(K, Option<i32>)> {
        map.keys.iter().map(|key| (key.clone(), None)).collect()
    }
}

pub struct AsRecord;
impl<K: Sample + PropertyKey + Named> Shape<K> for AsRecord {
    fn entries<M: Form>(map: &Map<K, Cell, M>) -> Vec<(K, Option<i32>)> {
        map.keys
            .property_order()
            .map(|at| (map.keys.items()[at].clone(), Some(map.vals[at].n)))
            .collect()
    }
    fn snapshot<M: Form>(map: &Map<K, Cell, M>) -> Option<Vec<K>> {
        let keys = map
            .keys
            .property_order()
            .map(|at| map.keys.items()[at].clone());
        Some(keys.collect())
    }
    fn by_name<M: Form>(map: &Map<K, Cell, M>, x: f64) -> Option<usize> {
        K::find_name(&map.keys, &property_name(x))
    }
    fn set_by_name<M: Form>(map: &mut Map<K, Cell, M>, x: f64, cell: Cell) -> usize {
        K::set_name(map, &property_name(x), cell)
    }
    fn names<M: Form>(map: &Map<K, Cell, M>) -> Vec<String> {
        map.keys.property_names()
    }
}

/// A property by its name, in a record of strings.
pub trait Named: Key {
    fn find_name<M: Mode>(_: &Keys<Self, M>, _: &str) -> Option<usize> {
        unreachable!("a record of numbers")
    }
    fn set_name<M: Mode>(_: &mut Map<Self, Cell, M>, _: &str, _: Cell) -> usize {
        unreachable!("a record of numbers")
    }
}
impl Named for String {
    fn find_name<M: Mode>(keys: &Keys<Self, M>, name: &str) -> Option<usize> {
        keys.find(name)
    }
    fn set_name<M: Mode>(map: &mut Map<Self, Cell, M>, name: &str, cell: Cell) -> usize {
        map.set(name, cell)
    }
}
macro_rules! numbers {
    ($($ty:ty)*) => { $(impl Named for $ty {})* };
}
numbers!(i8 i16 i32 i64 u8 u16 u32 u64 f32 f64);
