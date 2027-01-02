//! `Set`.

use super::key::Key;
use super::keys::{Keys, Left};
use super::mode::{Fixed, Mode, Pinning, Unpinned};
use crate::val::JsDefault;

/// `Set<K>`. See the [module](super) for the operations of the field `keys`.
#[derive(Debug)]
pub struct Set<K, M = Fixed> {
    /// The key column with its search, its walks and its pins.
    pub keys: Keys<K, M>,
}

impl<K, M: Mode> Set<K, M> {
    /// A set without entries. It allocates nothing.
    pub const fn new() -> Self {
        Self { keys: Keys::new() }
    }

    /// Removes the entry at a position. An entry that was removed before, which a pin keeps, is
    /// left as it is. The position is one of the column: another reaches a bounds check, at the
    /// removal or at the end of the pin.
    pub fn remove(&mut self, at: usize) {
        self.keys.detach(at);
    }

    /// `clear()`. The storage stays allocated.
    pub fn clear(&mut self) {
        self.keys.clear_keys();
    }

    /// A set of another mode with the same entries: `new Set(s)`.
    pub fn copied<N: Mode>(&self) -> Set<K, N>
    where
        K: Clone,
    {
        Set {
            keys: self.keys.copied(),
        }
    }
}

impl<K: Key, M: Mode> Set<K, M> {
    /// `add(key)`. The result is the position of the key. The key is copied when it is new.
    pub fn add(&mut self, key: K::Lent<'_>) -> usize {
        match self.keys.claim(key) {
            Ok(at) | Err(at) => at,
        }
    }

    /// [`add`](Self::add) of a key the caller owns: it moves into the set when it is new.
    pub fn add_owned(&mut self, key: K) -> usize {
        match self.keys.claim_owned(key) {
            Ok(at) | Err(at) => at,
        }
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

impl<K, M: Unpinned> Set<K, M> {
    /// Removes the entry at a position and returns its key. The position is that of an entry:
    /// another reaches a bounds check.
    pub fn take(&mut self, at: usize) -> K {
        self.keys.shift_out(at)
    }
}

impl<K, M: Pinning> Set<K, M> {
    /// Ends a pin that [`Keys::pin`] took. With the last one the removed entries are dropped
    /// and the others move down.
    ///
    /// Traps when no pin is held.
    pub fn unpin(&mut self) {
        if let Left::Marked = self.keys.release() {
            self.keys.sweep();
        }
    }
}

/// An unpinned set with the same entries.
impl<K: Clone, M: Mode> Clone for Set<K, M> {
    fn clone(&self) -> Self {
        self.copied()
    }
}
impl<K, M: Mode> Default for Set<K, M> {
    fn default() -> Self {
        Self::new()
    }
}
impl<K, M: Mode> JsDefault for Set<K, M> {
    fn js_default() -> Self {
        Self::new()
    }
}
