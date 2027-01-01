//! Storage that changes its length.

use alloc::vec::Vec;

use crate::sealed::Sealed;

/// Called before elements or characters are dropped because a `Cap<T, N>` place is full.
///
/// **In a build with `debug_assertions` it panics; otherwise it returns**, and the caller
/// keeps the part that fits. The profile of this crate decides, which Cargo takes from the
/// profile of the program.
#[cold]
#[track_caller]
pub fn capacity_exceeded(capacity: usize) {
    if cfg!(debug_assertions) {
        panic!("capacity {capacity} exceeded");
    }
}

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
    /// [`take_range`](Self::take_range), with `items` in the place of the range.
    fn replace_range(
        &mut self,
        start: usize,
        count: usize,
        items: Vec<Self::Item>,
    ) -> Vec<Self::Item>;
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
    fn replace_range(&mut self, start: usize, count: usize, items: Vec<T>) -> Vec<T> {
        self.splice(start..start + count, items).collect()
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
    fn replace_range(&mut self, start: usize, count: usize, items: Vec<T>) -> Vec<T> {
        let after = self.len() - start - count;
        if start + items.len() + after > N {
            capacity_exceeded(N);
        }
        let mut pop = |count: usize| -> Vec<T> { (0..count).filter_map(|_| self.pop()).collect() };
        // Both parts are in reverse order.
        let tail = pop(after);
        let mut removed = pop(count);
        removed.reverse();
        for item in items.into_iter().chain(tail.into_iter().rev()) {
            if self.push(item).is_err() {
                break;
            }
        }
        removed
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
