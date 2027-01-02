//! Storage that changes its length.

use alloc::vec::Vec;

use crate::sealed::Sealed;
use crate::trap;

/// Called before elements or characters are dropped because a `Cap<T, N>` place is full.
///
/// **In a build with `debug_assertions` it panics; otherwise it returns**, and the caller
/// keeps the part that fits. The profile of this crate decides, which Cargo takes from the
/// profile of the program.
#[cold]
#[track_caller]
pub fn capacity_exceeded(capacity: usize) {
    if cfg!(debug_assertions) {
        trap::begin();
        panic!("capacity {capacity} exceeded");
    }
}

/// Elements that are inserted together: an array, or a `Vec`. Their number is known.
pub trait Items<T>: IntoIterator<Item = T, IntoIter: ExactSizeIterator> {}
impl<T, I: IntoIterator<Item = T, IntoIter: ExactSizeIterator>> Items<T> for I {}

/// An array that grows and shrinks. The index of every method is in range: the functions of
/// [`seq`](crate::seq) clip the index they receive.
pub trait SeqBuf: Sealed {
    type Item;
    /// The number of elements.
    fn size(&self) -> usize;
    fn put_last(&mut self, value: Self::Item);
    /// Inserts before `index`, which is at most `size()`.
    fn put(&mut self, index: usize, value: Self::Item);
    fn take_last(&mut self) -> Option<Self::Item>;
    /// Removes the element at `index`, which is below `size()`.
    fn take(&mut self, index: usize) -> Self::Item;
    /// Removes `count` elements from `start`; the range is inside the array.
    fn take_range(&mut self, start: usize, count: usize) -> Vec<Self::Item>;
    /// Drops `count` elements from `start`; the range is inside the array.
    fn drop_range(&mut self, start: usize, count: usize);
    /// Calls [`capacity_exceeded`] when `added` elements do not fit in the place of `removed`.
    fn expect_room(&self, removed: usize, added: usize);
    /// Inserts `items` before `index`, which is at most `size()`. Without room for all, the
    /// elements from `index` on give way, the last one first, and then the last items.
    fn put_all(&mut self, index: usize, items: impl ExactSizeIterator<Item = Self::Item>);
    /// Inserts `items` behind the last element.
    fn put_all_last(&mut self, items: impl ExactSizeIterator<Item = Self::Item>);
    /// Drops the elements from `length` on.
    fn keep_first(&mut self, length: usize);
}

impl<T> Sealed for Vec<T> {}
impl<T> SeqBuf for Vec<T> {
    type Item = T;
    #[inline]
    fn size(&self) -> usize {
        self.len()
    }
    #[inline]
    fn put_last(&mut self, value: T) {
        self.push(value);
    }
    fn put(&mut self, index: usize, value: T) {
        self.insert(index, value);
    }
    #[inline]
    fn take_last(&mut self) -> Option<T> {
        self.pop()
    }
    fn take(&mut self, index: usize) -> T {
        self.remove(index)
    }
    fn take_range(&mut self, start: usize, count: usize) -> Vec<T> {
        self.drain(start..start + count).collect()
    }
    fn drop_range(&mut self, start: usize, count: usize) {
        self.drain(start..start + count);
    }
    #[inline]
    fn expect_room(&self, _: usize, _: usize) {}
    fn put_all(&mut self, index: usize, items: impl ExactSizeIterator<Item = T>) {
        let count = items.len();
        self.extend(items);
        self[index..].rotate_right(count);
    }
    #[inline]
    fn put_all_last(&mut self, items: impl ExactSizeIterator<Item = T>) {
        self.extend(items);
    }
    #[inline]
    fn keep_first(&mut self, length: usize) {
        self.truncate(length);
    }
}

impl<T, const N: usize> Sealed for heapless::Vec<T, N> {}
impl<T, const N: usize> SeqBuf for heapless::Vec<T, N> {
    type Item = T;
    #[inline]
    fn size(&self) -> usize {
        self.len()
    }
    fn put_last(&mut self, value: T) {
        if self.push(value).is_err() {
            capacity_exceeded(N);
        }
    }
    fn put(&mut self, index: usize, value: T) {
        if self.is_full() {
            capacity_exceeded(N);
            if index == N {
                return;
            }
            self.pop();
        }
        // There is a free slot and the index is at most the length, so the insertion succeeds.
        let _ = self.insert(index, value);
    }
    #[inline]
    fn take_last(&mut self) -> Option<T> {
        self.pop()
    }
    fn take(&mut self, index: usize) -> T {
        self.remove(index)
    }
    fn take_range(&mut self, start: usize, count: usize) -> Vec<T> {
        (0..count).map(|_| self.remove(start)).collect()
    }
    fn drop_range(&mut self, start: usize, count: usize) {
        self[start..].rotate_left(count);
        self.truncate(self.len() - count);
    }
    fn expect_room(&self, removed: usize, added: usize) {
        if self.len() - removed + added > N {
            capacity_exceeded(N);
        }
    }
    fn put_all(&mut self, index: usize, items: impl ExactSizeIterator<Item = T>) {
        self.truncate(index.max(N.saturating_sub(items.len())));
        let before = self.len();
        self.extend(items.take(N - before));
        let added = self.len() - before;
        self[index..].rotate_right(added);
    }
    fn put_all_last(&mut self, items: impl ExactSizeIterator<Item = T>) {
        self.put_all(self.len(), items);
    }
    #[inline]
    fn keep_first(&mut self, length: usize) {
        self.truncate(length);
    }
}

/// The value of a `Cap<T[], N>` place after the assignment of `items`. A longer array goes
/// to [`capacity_exceeded`]; if that returns, the result is its first `N` elements.
pub fn cap_from<T, const N: usize>(items: Vec<T>) -> heapless::Vec<T, N> {
    if items.len() > N {
        capacity_exceeded(N);
    }
    items.into_iter().take(N).collect()
}

/// The elements of a `Cap<T[], N>` value as a plain array.
pub fn from_cap<T, const N: usize>(items: heapless::Vec<T, N>) -> Vec<T> {
    items.into_iter().collect()
}

/// Types with a declared capacity.
pub trait Capacity: Sealed {
    const CAPACITY: usize;
}
impl<T, const N: usize> Capacity for heapless::Vec<T, N> {
    const CAPACITY: usize = N;
}
impl<const N: usize> Sealed for heapless::String<N> {}
impl<const N: usize> Capacity for heapless::String<N> {
    const CAPACITY: usize = N;
}
