//! The key column of a collection with its search.

use alloc::{string::String, vec::Vec};

use super::key::{Key, PropertyKey};
use super::mode::{Fixed, Mode, Pinning, Walk, Walking, rank};
use crate::trap::{Reason, stop};
use crate::val::JsDefault;

/// The greatest number of entries, removed entries under a pin included. A position and the
/// position after the last entry fit `u16`.
pub const LIMIT: usize = u16::MAX as usize;

/// Distinct keys in insertion order.
///
/// A *position* is an index of the columns. It stays the position of its entry until the next
/// removal, or, while a pin is held, until the release of the last pin.
#[derive(Debug)]
pub struct Keys<K, M = Fixed> {
    items: Vec<K>,
    /// The positions of the present entries in ascending order of their keys.
    order: Vec<u16>,
    mode: M,
}

/// The entries that left the search and the iteration under a pin, at the end of the last pin.
pub(super) enum Left {
    None,
    /// The entry at this position has left the key column.
    One(usize),
    /// The other columns drop the marked entries with [`drop_marked`], and then
    /// [`Keys::sweep`] follows.
    Marked,
}

/// Where a missing key belongs: the result of [`Keys::seek`] for the insertion that follows it.
/// An edit of the table in between makes it invalid.
#[derive(Clone, Copy, Debug)]
pub struct Slot(usize);

impl<K, M: Mode> Keys<K, M> {
    /// A column without keys. It allocates nothing.
    pub const fn new() -> Self {
        Self {
            items: Vec::new(),
            order: Vec::new(),
            mode: M::NEW,
        }
    }

    #[inline]
    pub(super) fn mode(&self) -> &M {
        &self.mode
    }

    /// `size`.
    #[inline]
    pub fn size(&self) -> i32 {
        self.order.len() as i32
    }

    /// The key column. In the mode [`Pinned`](super::Pinned) it can contain removed entries:
    /// see [`iter`](Self::iter).
    #[inline]
    pub fn items(&self) -> &[K] {
        &self.items
    }

    /// The first present entry at or after a position. The loop
    /// `let mut from = 0; while let Some(at) = keys.next(from) { from = at + 1; … }` visits
    /// every entry and borrows nothing while its body runs; the body removes no entry.
    #[inline]
    pub fn next(&self, from: usize) -> Option<usize> {
        let mut at = from;
        while self.is_removed(at) {
            at += 1;
        }
        (at < self.items.len()).then_some(at)
    }

    /// The entry at a position was removed under a pin.
    #[inline]
    pub fn is_removed(&self, at: usize) -> bool {
        is_marked(self.mode.marks(), at)
    }

    /// The keys of the present entries: a loop whose body does not edit the table.
    #[inline]
    pub fn iter(&self) -> impl Iterator<Item = &K> {
        present(&self.mode, self.items.iter())
    }

    /// `clear` of the key column. True when the entries left it, false when a pin keeps them.
    pub(super) fn clear_keys(&mut self) -> bool {
        self.order.clear();
        if self.mode.holds() {
            self.mode.mark_all(self.items.len());
            return false;
        }
        self.items.clear();
        self.mode.cleared();
        true
    }

    /// Removes the entry at a position from the key column. False when a pin keeps it there.
    pub(super) fn detach(&mut self, at: usize) -> bool {
        if self.mode.holds() {
            leave_order(&mut self.order, at, false);
            self.mode.mark(at);
            return false;
        }
        self.shift_out(at);
        true
    }

    /// Moves a key out of the column. The entries after it move down by one.
    pub(super) fn shift_out(&mut self, at: usize) -> K {
        leave_order(&mut self.order, at, true);
        self.mode.shifted(at);
        self.items.remove(at)
    }

    /// A column of another mode with the same keys: `new Set(m.keys())` is
    /// `Set { keys: m.keys.copied() }`. It has no walk and no pin, and no removed entry.
    pub fn copied<N: Mode>(&self) -> Keys<K, N>
    where
        K: Clone,
    {
        let mut items = Vec::with_capacity(self.order.len());
        items.extend(self.iter().cloned());
        let marks = self.mode.marks();
        let order = self.order.iter();
        Keys {
            items,
            order: order
                .map(|position| *position - rank(marks, *position))
                .collect(),
            mode: N::NEW,
        }
    }
}

impl<K: Key, M: Mode> Keys<K, M> {
    /// The position of a key, or where it belongs: `Ok` and `Err` as from
    /// [`slice::binary_search`].
    #[inline(never)]
    pub fn seek(&self, key: K::Lent<'_>) -> Result<usize, Slot> {
        let compare = K::probe(key);
        let (mut low, mut high) = (0, self.order.len());
        while low < high {
            let middle = (low + high) / 2;
            let at = usize::from(self.order[middle]);
            match compare(&self.items[at]) {
                core::cmp::Ordering::Less => low = middle + 1,
                core::cmp::Ordering::Equal => return Ok(at),
                core::cmp::Ordering::Greater => high = middle,
            }
        }
        Err(Slot(low))
    }

    /// The position of a key.
    #[inline]
    pub fn find(&self, key: K::Lent<'_>) -> Option<usize> {
        self.seek(key).ok()
    }

    /// `has(key)`.
    #[inline]
    pub fn has(&self, key: K::Lent<'_>) -> bool {
        self.seek(key).is_ok()
    }

    /// The position of a key that is added when it is missing: `Ok` when it was present, `Err`
    /// when it is new, and then the other columns receive their item.
    pub(super) fn claim(&mut self, key: K::Lent<'_>) -> Result<usize, usize> {
        match self.seek(key) {
            Ok(at) => Ok(at),
            Err(slot) => Err(self.append(slot, K::store(key))),
        }
    }

    /// [`claim`](Self::claim) of a key the caller owns: it moves into the column when it is new.
    pub(super) fn claim_owned(&mut self, key: K) -> Result<usize, usize> {
        match self.seek(key.lend()) {
            Ok(at) => Ok(at),
            Err(slot) => Err(self.append(slot, key.adopt())),
        }
    }

    /// Appends the stored form of a key that [`seek`](Self::seek) did not find, and returns its
    /// position.
    pub(super) fn append(&mut self, slot: Slot, key: K) -> usize {
        let at = self.items.len();
        if at >= LIMIT {
            stop(Reason::StateLimit);
        }
        self.items.push(key);
        self.order.insert(slot.0, at as u16);
        at
    }
}

impl<K, M: Walking> Keys<K, M> {
    /// Opens a walk before the first entry. The walk needs [`close`](Self::close) on every path.
    pub fn open(&mut self) -> Walk {
        self.mode.walks().open()
    }

    /// The position of the next entry. `None` at the end, and then at every later call too.
    ///
    /// The walk is open. A closed one can stand for another walk or reach a bounds check.
    pub fn step(&mut self, walk: Walk) -> Option<usize> {
        let from = self.mode.walks().position(walk)?;
        let at = self.next(from);
        self.mode.walks().visited(walk, at);
        at
    }

    /// Ends an open walk, finished or not. It is not used afterwards: a second `close` can close
    /// another walk or reach a bounds check.
    pub fn close(&mut self, walk: Walk) {
        self.mode.walks().close(walk);
    }
}

impl<K, M: Pinning> Keys<K, M> {
    /// Keeps every entry at its position until the `unpin` of the collection. Pins are counted,
    /// and end in any order.
    #[inline]
    pub fn pin(&mut self) {
        self.mode.pin();
    }

    /// Ends a pin. The result is what the other columns still have to drop.
    ///
    /// One marked entry, the frequent case, leaves like an entry without a pin: the move of a
    /// block of memory is faster than a turn for each entry. Several leave in one pass, because
    /// a move for each of them is quadratic.
    pub(super) fn release(&mut self) -> Left {
        self.mode.unpin();
        if self.mode.holds() || self.mode.marks().is_empty() {
            Left::None
        } else if let Some(at) = self.mode.only_mark() {
            self.shift_out(usize::from(at));
            Left::One(usize::from(at))
        } else {
            Left::Marked
        }
    }

    /// Drops the marked entries from the key column and corrects the positions of the others.
    pub(super) fn sweep(&mut self) {
        let marks = self.mode.marks();
        drop_marked(&mut self.items, marks);
        // A marked entry left the permutation when it was removed.
        for position in &mut self.order {
            *position -= rank(marks, *position);
        }
        self.mode.swept();
    }
}

impl<K: PropertyKey, M: Mode> Keys<K, M> {
    /// The positions of the entries in the order in which JavaScript enumerates the properties
    /// of an object: array indices ascending, then the other keys in insertion order. The
    /// result is a snapshot and borrows nothing.
    pub fn property_order(&self) -> impl Iterator<Item = usize> + use<K, M> {
        let is_index = |at: usize| self.items[at].is_array_index();
        let mut order = Vec::with_capacity(self.order.len());
        // The permutation has the array indices in ascending order.
        order.extend(self.order.iter().filter(|at| is_index(usize::from(**at))));
        let mut from = 0;
        while let Some(at) = self.next(from) {
            from = at + 1;
            if !is_index(at) {
                order.push(at as u16);
            }
        }
        order.into_iter().map(|at: u16| usize::from(at))
    }

    /// `Object.keys(o)`. A `for…in` loop whose body edits the record visits these names as far
    /// as [`has`](Self::has) finds each at its turn: it skips a removed property, visits one
    /// that was removed and added again, and does not visit an added one.
    pub fn property_names(&self) -> Vec<String> {
        self.property_order()
            .map(|at| self.items[at].name())
            .collect()
    }
}

/// An unpinned column with the same keys.
impl<K: Clone, M: Mode> Clone for Keys<K, M> {
    fn clone(&self) -> Self {
        self.copied()
    }
}
impl<K, M: Mode> Default for Keys<K, M> {
    fn default() -> Self {
        Self::new()
    }
}
impl<K, M: Mode> JsDefault for Keys<K, M> {
    fn js_default() -> Self {
        Self::new()
    }
}

/// The items of a column without those of removed entries.
#[inline]
pub(super) fn present<T>(
    mode: &impl Mode,
    column: impl Iterator<Item = T>,
) -> impl Iterator<Item = T> {
    let marks = mode.marks();
    column
        .enumerate()
        .filter(move |(at, _)| marks.is_empty() || !is_marked(marks, *at))
        .map(|(_, item)| item)
}

#[inline]
fn is_marked(marks: &[u16], at: usize) -> bool {
    marks
        .binary_search_by(|mark| usize::from(*mark).cmp(&at))
        .is_ok()
}

/// Removes the items at the marked positions from a column. The marks are ascending, and the
/// other items keep their order.
pub(super) fn drop_marked<T>(column: &mut Vec<T>, marks: &[u16]) {
    let first = marks
        .first()
        .map_or(column.len(), |mark| usize::from(*mark));
    let mut dropped = 0;
    for at in first..column.len() {
        let mark = marks.get(dropped).map(|mark| usize::from(*mark));
        if mark == Some(at) {
            dropped += 1;
        } else {
            column.swap(at - dropped, at);
        }
    }
    column.truncate(column.len() - dropped);
}

/// Removes a position from the permutation. With `shift` the entry leaves the columns, and the
/// positions above it move down by one.
#[inline(never)]
fn leave_order(order: &mut Vec<u16>, at: usize, shift: bool) {
    order.retain_mut(|position| {
        let here = usize::from(*position);
        *position -= u16::from(shift && here > at);
        here != at
    });
}
