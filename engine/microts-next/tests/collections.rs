//! `coll` as generated programs use it. Each program has its source above it and is written
//! the way the compiler emits it. The values have no `Clone` and the keys count their copies, so
//! a copy that JavaScript does not make fails to compile or fails the test.

use std::cell::Cell;
use std::cmp::Ordering;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::Instant;

use microts::coll::{Fixed, Key, LIMIT, Map, Mode, Pinned, Set, Walked};
use microts::trap::Reason;
use microts::val::JsDefault;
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

/// An object of the program. It has no `Clone`.
#[derive(Debug, PartialEq)]
struct Item {
    n: f64,
    tags: Vec<String>,
}
impl JsDefault for Item {
    fn js_default() -> Self {
        item(-1.0)
    }
}
fn item(n: f64) -> Item {
    Item {
        n,
        tags: Vec::new(),
    }
}

fn keys<V, M: Mode>(map: &Map<String, V, M>) -> Vec<&str> {
    map.keys.iter().map(String::as_str).collect()
}

/// `for (const k of words) counts[k] = (counts[k] ?? 0) + 1;`
#[test]
fn a_count_searches_once_and_copies_a_new_key() {
    fn count<M: Mode>(counts: &mut Map<Name, f64, M>, words: &[&str]) {
        for &k in words {
            let seat = counts.keys.seek(k);
            let n = match seat {
                Ok(at) => counts.vals[at],
                Err(_) => 0.0,
            };
            counts.put(seat, k, n + 1.0);
        }
    }
    fn run<M: Mode>() {
        COPIES.set(0);
        let mut counts = Map::<Name, f64, M>::new();
        count(&mut counts, &["b", "a", "b", "c", "b", "a"]);
        let entries: Vec<_> = counts.iter().map(|(k, n)| (k.lend(), *n)).collect();
        assert_eq!(entries, [("b", 3.0), ("a", 2.0), ("c", 1.0)]);
        assert_eq!(COPIES.get(), 3, "one copy for each new key");
    }
    run::<Fixed>();
    run::<Walked>();
    run::<Pinned>();
}

/// ```ts
/// let e = m.get(k);
/// if (e === undefined) { e = { n: 0, tags: [] }; m.set(k, e); }
/// e.n += 1; e.tags.push(tag);
/// (groups[k] ??= []).push(tag);
/// ```
#[test]
fn get_or_create_is_one_place() {
    fn touch(m: &mut Map<Name, Item>, groups: &mut Map<String, Vec<String>>, k: &str, tag: &str) {
        let seat = m.keys.seek(k);
        let e = match seat {
            Ok(at) => at,
            Err(_) => m.put(seat, k, item(0.0)),
        };
        m.vals[e].n += 1.0;
        m.vals[e].tags.push(tag.into());

        let at = match groups.keys.find(k) {
            Some(at) => at,
            None => groups.set(k, Vec::new()),
        };
        groups.vals[at].push(tag.into());
    }
    COPIES.set(0);
    let (mut m, mut groups) = (Map::new(), Map::new());
    for (k, tag) in [("x", "1"), ("y", "2"), ("x", "3")] {
        touch(&mut m, &mut groups, k, tag);
    }
    assert_eq!(COPIES.get(), 2);
    assert_eq!(m.vals[0].tags, ["1", "3"]);
    assert_eq!((m.vals[0].n, m.vals[1].n), (2.0, 1.0));
    assert_eq!(groups.vals, [vec!["1", "3"], vec!["2"]]);
}

/// ```ts
/// for (const [k, e] of m) {
///   e.n -= 1;
///   if (e.n <= 0) { m.delete(k); gone.push(e); }
/// }
/// ```
/// The key is at the position of the walk, so its removal neither searches nor copies it.
#[test]
fn a_loop_removes_its_current_entry() {
    fn expire(m: &mut Map<Name, Item, Walked>, gone: &mut Vec<Item>) {
        let walk = m.keys.open();
        while let Some(at) = m.keys.step(walk) {
            m.vals[at].n -= 1.0;
            if m.vals[at].n <= 0.0 {
                let (_, e) = m.take(at);
                gone.push(e);
            }
        }
        m.keys.close(walk);
    }
    COPIES.set(0);
    let mut m = Map::new();
    for (k, n) in [("a", 1.0), ("b", 1.0), ("c", 3.0), ("d", 1.0), ("e", 2.0)] {
        m.set(k, item(n));
    }
    let mut gone = Vec::new();
    expire(&mut m, &mut gone);
    let left: Vec<_> = m.iter().map(|(k, e)| (k.lend(), e.n)).collect();
    assert_eq!(left, [("c", 2.0), ("e", 1.0)]);
    assert_eq!(gone.len(), 3);
    assert_eq!(COPIES.get(), 5);
}

/// ```ts
/// function release(id) { const h = m.get(id); if (!h) return; m.delete(id); sent += h.n; }
/// for (const [id, h] of m) { h.n += 1; if (h.n > 3) { release(id); last = h.n; } }
/// ```
/// The callee removes the entry of the loop. Both functions hold a name of it.
#[test]
fn a_callee_removes_the_entry_of_the_loop() {
    struct App {
        m: Map<f64, Item, Pinned>,
        sent: f64,
        last: f64,
    }
    fn release(app: &mut App, id: f64) {
        let Some(h) = app.m.keys.find(id) else {
            return;
        };
        app.m.keys.pin();
        app.m.remove(h);
        app.sent += app.m.vals[h].n;
        app.m.unpin();
    }
    fn step(app: &mut App) {
        let walk = app.m.keys.open();
        while let Some(h) = app.m.keys.step(walk) {
            let id = app.m.keys.items()[h];
            app.m.vals[h].n += 1.0;
            if app.m.vals[h].n > 3.0 {
                app.m.keys.pin();
                release(app, id);
                app.last = app.m.vals[h].n;
                app.m.unpin();
            }
        }
        app.m.keys.close(walk);
    }
    let mut app = App {
        m: Map::new(),
        sent: 0.0,
        last: 0.0,
    };
    for id in 0..40 {
        app.m.set(f64::from(id), item(f64::from(id % 4)));
    }
    step(&mut app);
    assert_eq!((app.m.keys.size(), app.sent, app.last), (30, 40.0, 4.0));
    assert!(app.m.keys.iter().all(|id| id % 4.0 != 3.0));
}

/// ```ts
/// for (const [k] of m) { const c = new Map(m); c.delete(k); c.set("z", 9); sizes.push(c.size); }
/// ```
/// The copy is made while the source has a walk, a pin and a removed entry, and has none itself.
#[test]
fn a_copy_made_in_a_loop_is_an_ordinary_table() {
    let mut m = Map::<String, f64, Pinned>::new();
    for k in 0..12 {
        m.set(&format!("k{k}"), f64::from(k));
    }
    let mut sizes = Vec::new();
    m.keys.pin();
    m.delete("k3");
    let walk = m.keys.open();
    while let Some(at) = m.keys.step(walk) {
        let mut c = m.clone();
        let removed = c
            .keys
            .find(m.keys.items()[at].as_str())
            .expect("a copied key");
        c.remove(removed);
        c.set("z", 9.0);
        assert_eq!(c.keys.items().len(), c.vals.len());
        // The removal took the entry out of the columns, so no pin came with the copy.
        sizes.push(c.keys.items().len());
        assert!(c.keys.items().iter().all(|k| c.keys.has(k)));
    }
    m.keys.close(walk);
    m.unpin();
    assert_eq!(sizes, [11; 11]);
    assert_eq!(
        m.vals,
        [0.0, 1.0, 2.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0]
    );

    // A copy into a mode of its own: no state of the source comes along.
    let fixed: Map<String, f64> = m.copied();
    assert_eq!(keys(&fixed), keys(&m));
    let names = Set::<String> {
        keys: m.keys.copied(),
    };
    assert_eq!(names.keys.size(), 11);
}

/// `for (const [k, e] of m) e.tags.push(k);` lends the keys and writes the values.
#[test]
fn a_loop_lends_keys_and_writes_values() {
    let mut m = Map::<String, Item>::new();
    m.set("a", item(1.0));
    m.set_owned("b".into(), item(2.0));
    for (k, e) in m.iter_mut() {
        e.tags.push(k.clone());
    }
    for (k, e) in m.keys.items().iter().zip(&mut m.vals) {
        e.tags.push(k.clone());
    }
    // The body reads another entry, so the loop borrows nothing.
    let mut from = 0;
    while let Some(at) = m.keys.next(from) {
        from = at + 1;
        m.vals[at].n += m.keys.find("b").map_or(0.0, |b| m.vals[b].n);
    }
    assert_eq!((m.vals[0].n, m.vals[1].n), (3.0, 4.0));
    assert_eq!(m.vals[1].tags, ["b", "b"]);
}

/// ```ts
/// for (const x of q) { q.delete(x); if (x < 1_000_000) q.add(x + 1); }
/// ```
#[test]
fn a_worklist_holds_what_is_present() {
    let mut q = Set::<f64, Walked>::new();
    q.add(0.0);
    let mut turns = 0;
    let walk = q.keys.open();
    while let Some(at) = q.keys.step(walk) {
        let x = q.take(at);
        turns += 1;
        if x < 1_000_000.0 {
            q.add(x + 1.0);
        }
        assert!(q.keys.items().len() <= 1);
    }
    q.keys.close(walk);
    assert_eq!(turns, 1_000_001);
}

/// `cache.delete(cache.keys().next().value)`, and `cache.get(k)` with an update of its age.
#[test]
fn the_oldest_entry_leaves_first() {
    let mut cache = Map::<String, f64>::new();
    for k in 0..20 {
        cache.set_owned(format!("k{k}"), 0.0);
        if k % 3 == 0
            && let Some(at) = cache.keys.find("k0")
        {
            let (key, value) = cache.take(at);
            cache.set_owned(key, value + 1.0);
        }
        if cache.keys.size() > 4
            && let Some(at) = cache.keys.next(0)
        {
            cache.remove(at);
        }
    }
    assert_eq!(keys(&cache), ["k17", "k18", "k0", "k19"]);
}

/// Names of several entries end in any order, and the last one moves its object out.
#[test]
fn pins_end_in_any_order() {
    let mut m = Map::<u32, Item, Pinned>::new();
    for id in 0..30 {
        m.set(id, item(f64::from(id)));
    }
    let (a, b) = (3, 20);
    m.keys.pin();
    m.keys.pin();
    m.keys.pin();
    m.delete(a as u32);
    m.remove(a);
    m.delete(b as u32);
    m.delete(10);
    assert!(m.keys.is_removed(a) && !m.keys.is_removed(4));
    assert_eq!((m.keys.size(), m.keys.items().len()), (27, 30));
    // The key is a new entry; the object under the old name is the old one.
    m.set(3, item(300.0));
    m.vals[a].n += 0.5;
    assert_eq!(m.unpin_take(a), item(3.5));
    m.vals[b].n += 0.5;
    assert_eq!(m.unpin_take(b), item(20.5));
    assert_eq!(m.keys.items().len(), 31);
    m.unpin();
    assert_eq!((m.keys.items().len(), m.vals.len()), (28, 28));
    assert_eq!(m.keys.find(3).map(|at| m.vals[at].n), Some(300.0));
    for (at, id) in m.keys.items().iter().enumerate() {
        assert_eq!(m.keys.find(*id), Some(at));
    }
}

#[test]
fn a_clear_under_a_pin_keeps_the_named_object() {
    let mut m = Map::<String, Item, Pinned>::new();
    m.set("a", item(1.0));
    m.set("b", item(2.0));
    let walk = m.keys.open();
    let h = m.keys.step(walk).expect("an entry");
    m.keys.pin();
    m.clear();
    m.set("c", item(3.0));
    m.vals[h].n += 1.0;
    assert_eq!((m.keys.size(), m.vals[h].n), (1, 2.0));
    assert_eq!(keys(&m), ["c"]);
    m.unpin();
    assert_eq!(m.keys.step(walk).map(|at| m.vals[at].n), Some(3.0));
    assert_eq!(m.keys.step(walk), None);
    m.set("d", item(4.0));
    assert_eq!(m.keys.step(walk), None, "a finished walk stays finished");
    m.keys.close(walk);
}

#[test]
fn walks_close_in_any_order() {
    let mut s = Set::<u32, Walked>::new();
    for id in 0..5 {
        s.add(id);
    }
    let (a, b, c) = (s.keys.open(), s.keys.open(), s.keys.open());
    assert_eq!(
        (s.keys.step(a), s.keys.step(c), s.keys.step(c)),
        (Some(0), Some(0), Some(1))
    );
    s.keys.close(a);
    let d = s.keys.open();
    s.delete(0);
    assert_eq!(
        (s.keys.step(b), s.keys.step(c), s.keys.step(d)),
        (Some(0), Some(1), Some(0))
    );
    s.keys.close(c);
    s.keys.close(d);
    s.delete(1);
    assert_eq!(s.keys.step(b), Some(0));
    s.keys.close(b);
    let e = s.keys.open();
    assert_eq!(s.keys.step(e), Some(0));
    s.keys.close(e);
}

/// 65,535 entries fit, and the next insertion traps. Removed entries under a pin count.
#[test]
fn the_number_of_entries_is_limited() {
    let mut s = Set::<u32, Pinned>::new();
    for id in 0..LIMIT as u32 {
        s.add(id);
    }
    assert_eq!((s.keys.size(), s.keys.find(65_534)), (65_535, Some(65_534)));
    assert_eq!(s.keys.next(LIMIT), None);
    let add = |s: &mut Set<u32, Pinned>, id: u32| catch_unwind(AssertUnwindSafe(|| s.add(id)));
    assert!(add(&mut s, 70_000).is_err());
    assert!(add(&mut s, 0).is_ok(), "a present key needs no room");
    s.keys.pin();
    s.clear();
    assert_eq!((s.keys.next(0), s.keys.size()), (None, 0));
    let text = add(&mut s, 70_000).expect_err("a trap");
    assert_eq!(
        text.downcast_ref::<String>().map(String::as_str),
        Some(Reason::StateLimit.text())
    );
    s.unpin();
    assert!(add(&mut s, 70_000).is_ok());
}

/// The value of a present entry has a name in the collection.
#[test]
fn a_present_entry_is_not_taken_under_a_pin() {
    let mut m = Map::<u32, Item, Pinned>::new();
    m.set(1, item(1.0));
    m.keys.pin();
    assert!(catch_unwind(AssertUnwindSafe(|| m.unpin_take(0))).is_err());
}

/// A release that no pin precedes stops the program. Without the trap the count would wrap, and
/// the table would keep every entry removed later.
#[test]
fn a_release_without_a_pin_traps() {
    let mut s = Set::<u32, Pinned>::new();
    s.add(1);
    s.keys.pin();
    s.unpin();
    let text = catch_unwind(AssertUnwindSafe(|| s.unpin())).expect_err("a trap");
    assert_eq!(
        text.downcast_ref::<String>().map(String::as_str),
        Some(Reason::Unreachable.text())
    );
    s.delete(1);
    assert!(s.keys.items().is_empty());
}

/// ```ts
/// const e = m.get(k)!; m.clear(); for (const k of more) m.set(k, {…}); use(e);
/// ```
/// The end of the last pin drops all removed entries in one pass. With a pass for each of them
/// this test does thousands of times the work of the loop it measures against.
#[test]
fn many_removed_entries_leave_in_one_pass() {
    const COUNT: u32 = 30_000;
    let refill = |m: &mut Map<u32, u32, Pinned>| {
        m.clear();
        for id in 0..COUNT {
            m.set(id, id);
        }
    };
    let mut m = Map::new();
    refill(&mut m);
    let start = Instant::now();
    refill(&mut m);
    let plain = start.elapsed();

    m.keys.pin();
    refill(&mut m);
    let walk = m.keys.open();
    m.keys.step(walk);
    assert_eq!(m.keys.items().len(), 2 * COUNT as usize);
    let start = Instant::now();
    m.unpin();
    let release = start.elapsed();
    assert!(release < plain * 20, "{release:?} against {plain:?}");
    assert_eq!((m.keys.items().len(), m.vals.len()), (30_000, 30_000));
    assert_eq!(m.keys.step(walk), Some(1), "the walk moved down");
    m.keys.close(walk);
    assert!((0..COUNT).all(|id| m.keys.find(id) == Some(id as usize)));
}
