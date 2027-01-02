//! `Map`, and `Record`.

use alloc::vec::Vec;

use super::key::Key;
use super::keys::{Keys, Left, Slot, drop_marked, present};
use super::mode::{Fixed, Mode, Pinning, Unpinned};
use crate::trap::{Reason, stop};
use crate::val::{JsDefault, take};

/// `Map<K, V>`, and `Record` by the type of its key.
///
/// See the [module](super) for the operations of the field `keys`.
#[derive(Debug)]
pub struct Map<K, V, M = Fixed> {
    /// The key column with its search, its walks and its pins.
    pub keys: Keys<K, M>,
    /// The value of the entry at each position. The length changes only through the operations
    /// of the map.
    pub vals: Vec<V>,
}

impl<K, V, M: Mode> Map<K, V, M> {
    /// A map without entries. It allocates nothing.
    pub const fn new() -> Self {
        Self {
            keys: Keys::new(),
            vals: Vec::new(),
        }
    }

    /// Stores the value of an entry whose key has a position.
    fn fill(&mut self, claimed: Result<usize, usize>, value: V) -> usize {
        match claimed {
            Ok(at) => {
                self.vals[at] = value;
                at
            }
            Err(at) => {
                self.vals.push(value);
                at
            }
        }
    }

    /// The present entries in insertion order: a loop whose body edits neither keys nor
    /// values.
    #[inline]
    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        present(self.keys.mode(), self.keys.items().iter().zip(&self.vals))
    }

    /// The present entries in insertion order: a loop whose body writes the values, and does
    /// not add or remove an entry.
    #[inline]
    pub fn iter_mut(&mut self) -> impl Iterator<Item = (&K, &mut V)> {
        present(
            self.keys.mode(),
            self.keys.items().iter().zip(&mut self.vals),
        )
    }

    /// Removes the entry at a position. An entry that was removed before, which a pin keeps, is
    /// left as it is. The position is one of the columns: another reaches a bounds check, at the
    /// removal or at the end of the pin.
    pub fn remove(&mut self, at: usize) {
        if self.keys.detach(at) {
            self.vals.remove(at);
        }
    }

    /// `clear()`. The storage stays allocated.
    pub fn clear(&mut self) {
        if self.keys.clear_keys() {
            self.vals.clear();
        }
    }

    /// A map of another mode with copies of the present entries: `new Map(m)`, `{ ...o }`.
    pub fn copied<N: Mode>(&self) -> Map<K, V, N>
    where
        K: Clone,
        V: Clone,
    {
        let mut vals = Vec::with_capacity(self.keys.size() as usize);
        vals.extend(present(self.keys.mode(), self.vals.iter()).cloned());
        Map {
            keys: self.keys.copied(),
            vals,
        }
    }
}

impl<K: Key, V, M: Mode> Map<K, V, M> {
    /// `set(key, value)`. The result is the position of the entry: after the call it is the
    /// place of the object that moved in. The key is copied when it is new. The entry of a
    /// present key keeps its position and its key.
    pub fn set(&mut self, key: K::Lent<'_>, value: V) -> usize {
        let claimed = self.keys.claim(key);
        self.fill(claimed, value)
    }

    /// [`set`](Self::set) with a key the caller owns: it moves into the table when it is new.
    pub fn set_owned(&mut self, key: K, value: V) -> usize {
        let claimed = self.keys.claim_owned(key);
        self.fill(claimed, value)
    }

    /// [`set`](Self::set) after the search: `seat` is the result of [`Keys::seek`] for the same
    /// key, with no insertion and no removal since. An update that reads the entry first
    /// (`counts[k] = (counts[k] ?? 0) + 1`) searches once.
    pub fn put(&mut self, seat: Result<usize, Slot>, key: K::Lent<'_>, value: V) -> usize {
        let claimed = match seat {
            Ok(at) => Ok(at),
            Err(slot) => Err(self.keys.append(slot, K::store(key))),
        };
        self.fill(claimed, value)
    }

    /// `delete(key)`: whether the key was present.
    pub fn delete(&mut self, key: K::Lent<'_>) -> bool {
        let at = self.keys.find(key);
        if let Some(at) = at {
            self.remove(at);
        }
        at.is_some()
    }
}

impl<K, V, M: Unpinned> Map<K, V, M> {
    /// Removes the entry at a position and returns it. Nothing is copied. The position is that of
    /// an entry: another reaches a bounds check.
    pub fn take(&mut self, at: usize) -> (K, V) {
        (self.keys.shift_out(at), self.vals.remove(at))
    }
}

impl<K, V, M: Pinning> Map<K, V, M> {
    /// Ends a pin that [`Keys::pin`] took. With the last one the removed entries are dropped
    /// and the others move down.
    ///
    /// Traps when no pin is held.
    pub fn unpin(&mut self) {
        match self.keys.release() {
            Left::None => {}
            Left::One(at) => {
                self.vals.remove(at);
            }
            Left::Marked => {
                drop_marked(&mut self.vals, self.keys.mode().marks());
                self.keys.sweep();
            }
        }
    }

    /// Ends the pin of the last name of an entry that was removed under it, and moves the value
    /// out. While other pins are held, the place keeps the default value of the type, which no
    /// name reads.
    ///
    /// Traps when the entry is present, and when no pin is held.
    pub fn unpin_take(&mut self, at: usize) -> V
    where
        V: JsDefault,
    {
        if !self.keys.is_removed(at) {
            stop(Reason::Unreachable);
        }
        let value = take(&mut self.vals[at]);
        self.unpin();
        value
    }
}

/// An unpinned table with copies of the present entries.
impl<K: Clone, V: Clone, M: Mode> Clone for Map<K, V, M> {
    fn clone(&self) -> Self {
        self.copied()
    }
}
impl<K, V, M: Mode> Default for Map<K, V, M> {
    fn default() -> Self {
        Self::new()
    }
}
impl<K, V, M: Mode> JsDefault for Map<K, V, M> {
    fn js_default() -> Self {
        Self::new()
    }
}
