//! `seq.*`: arrays and capacity buffers.
//!
//! Operations that read or overwrite elements take slices, to which `Vec<T>`,
//! `heapless::Vec<T, N>` and `[T; N]` are lent. Operations that change the length take a
//! [`SeqBuf`], implemented by `Vec<T>` and `heapless::Vec<T, N>`.
//!
//! An index outside the array is ignored by a write and gives `None` on removal.
//!
//! # Capacity
//!
//! An operation on a full `heapless::Vec<T, N>` has the result of the guest: the first `N`
//! elements of the array JavaScript would hold, after [`capacity_exceeded`]. `push` drops
//! the new element; `unshift` and `insert` drop the last one; `splice` drops from the end.

mod buf;
mod sort;
mod window;

use alloc::{borrow::ToOwned, string::String, vec, vec::Vec};

pub use buf::{Capacity, Items, SeqBuf, cap_from, capacity_exceeded, from_cap};
pub use sort::sort_by;
pub use window::{
    copy_range, copy_range_within, copy_rect, copy_rect_within, fill_range, fill_rect,
};

use crate::index::{from_end, non_negative};
use crate::num::Int;
use crate::text::{JsDisplay, join_into};
use crate::val::JsEq;

/// The index that stands for an omitted end of [`slice()`].
pub const END: i32 = i32::MAX;

/// `xs.length`.
#[inline]
pub fn length<T>(items: &[T]) -> i32 {
    items.len() as i32
}

/// The index a negative index counted from the end denotes, in `0..=length(items)`. The
/// compiler applies it to the bounds of `xs.fill(value, start, end)` before
/// [`fill_range`], which clips a negative bound to 0.
#[inline]
pub fn relative_index<T>(items: &[T], index: i32) -> i32 {
    from_end(index, items.len()) as i32
}

/// An index of any integer type as a Rust index. What does not fit `usize` becomes its
/// greatest value, which is outside every array: the access panics, as for any other index
/// out of range. For a type of at most 32 bits the operator `as` has the same effect.
#[inline]
pub fn position<I: Int>(index: I) -> usize {
    let (magnitude, negative) = index.magnitude();
    if negative {
        usize::MAX
    } else {
        usize::try_from(magnitude).unwrap_or(usize::MAX)
    }
}

/// A new empty array with room for `count` elements; a negative count is 0.
#[inline]
pub fn with_capacity<T>(count: i32) -> Vec<T> {
    Vec::with_capacity(non_negative(count))
}

/// std `fill(count, value)`: a new array of `count` copies of a lent value, a `&str` for
/// strings and a slice for arrays; a negative count is 0.
pub fn filled<T: Clone, V: ToOwned<Owned = T> + ?Sized>(count: i32, value: &V) -> Vec<T> {
    vec![value.to_owned(); non_negative(count)]
}

/// `xs.includes(value)`: by [`JsEq::same_value_zero`], which finds NaN.
pub fn includes<T: JsEq<U>, U: ?Sized>(items: &[T], value: &U) -> bool {
    items.iter().any(|item| item.same_value_zero(value))
}

/// `xs.indexOf(value)`: by [`JsEq::js_eq`], which does not find NaN; -1 when absent.
pub fn index_of<T: JsEq<U>, U: ?Sized>(items: &[T], value: &U) -> i32 {
    items
        .iter()
        .position(|item| item.js_eq(value))
        .map_or(-1, |index| index as i32)
}

/// `xs.lastIndexOf(value)`; -1 when absent.
pub fn last_index_of<T: JsEq<U>, U: ?Sized>(items: &[T], value: &U) -> i32 {
    items
        .iter()
        .rposition(|item| item.js_eq(value))
        .map_or(-1, |index| index as i32)
}

/// `xs.slice(start, end)`: negative indices count from the end.
pub fn slice<T: Clone>(items: &[T], start: i32, end: i32) -> Vec<T> {
    let (start, end) = (from_end(start, items.len()), from_end(end, items.len()));
    items.get(start..end).unwrap_or(&[]).to_vec()
}

/// `a.concat(b)`.
pub fn concat<T: Clone>(a: &[T], b: &[T]) -> Vec<T> {
    let mut out = Vec::with_capacity(a.len() + b.len());
    out.extend_from_slice(a);
    out.extend_from_slice(b);
    out
}

/// `xs.flat()` of an array of arrays: the elements of the inner arrays in order. The inner
/// arrays are `Vec<T>`, `heapless::Vec<T, N>` or `[T; N]`.
pub fn flat<T: Clone, S: AsRef<[T]>>(items: &[S]) -> Vec<T> {
    let mut out = Vec::with_capacity(items.iter().map(|item| item.as_ref().len()).sum());
    for item in items {
        out.extend_from_slice(item.as_ref());
    }
    out
}

/// `xs.join(separator)`: an absent element is empty.
pub fn join<T: JsDisplay>(items: &[T], separator: &str) -> String {
    let mut out = String::new();
    join_into(&mut out, items, separator);
    out
}

/// `xs.push(value)`, without JavaScript's result.
#[inline]
pub fn push<B: SeqBuf>(target: &mut B, value: B::Item) {
    target.put_last(value);
}

/// `xs.pop()`.
#[inline]
pub fn pop<B: SeqBuf>(target: &mut B) -> Option<B::Item> {
    target.take_last()
}

/// `xs.shift()`.
pub fn shift<B: SeqBuf>(target: &mut B) -> Option<B::Item> {
    remove_at(target, 0)
}

/// `xs.unshift(value)`, without JavaScript's result.
pub fn unshift<B: SeqBuf>(target: &mut B, value: B::Item) {
    target.put(0, value);
}

/// std `insert(xs, index, value)`: the index is clamped to `0..=length`.
pub fn insert<B: SeqBuf>(target: &mut B, index: i32, value: B::Item) {
    let index = non_negative(index).min(target.size());
    target.put(index, value);
}

/// std `removeAt(xs, index)`; `None` for an index outside the array.
pub fn remove_at<B: SeqBuf>(target: &mut B, index: i32) -> Option<B::Item> {
    let index = usize::try_from(index)
        .ok()
        .filter(|index| *index < target.size())?;
    Some(target.take(index))
}

/// The range `(start, count)` the first two arguments of `xs.splice` denote in an array of
/// `len` elements. A negative start counts from the end; the count is clipped to the
/// elements after the start.
fn splice_range(len: usize, start: i32, delete_count: i32) -> (usize, usize) {
    let start = from_end(start, len);
    (start, non_negative(delete_count).min(len - start))
}

/// `xs.splice(start, deleteCount)`: removes a range and returns it. A negative start
/// counts from the end; the count is clipped to the elements after the start, and [`END`]
/// removes all of them.
pub fn remove_range<B: SeqBuf>(target: &mut B, start: i32, delete_count: i32) -> Vec<B::Item> {
    let (start, count) = splice_range(target.size(), start, delete_count);
    target.take_range(start, count)
}

/// `xs.splice(start, deleteCount, ...items)`: [`remove_range`] with `items` inserted in the
/// place of the range. The result is the removed elements.
pub fn splice<B: SeqBuf, I: Items<B::Item>>(
    target: &mut B,
    start: i32,
    delete_count: i32,
    items: I,
) -> Vec<B::Item> {
    let (start, count) = splice_range(target.size(), start, delete_count);
    let items = items.into_iter();
    target.expect_room(count, items.len());
    let removed = target.take_range(start, count);
    target.put_all(start, items);
    removed
}

/// [`remove_range`] where nothing reads the result: the elements are dropped in place.
pub fn drop_range<B: SeqBuf>(target: &mut B, start: i32, delete_count: i32) {
    let (start, count) = splice_range(target.size(), start, delete_count);
    target.drop_range(start, count);
}

/// [`drop_range`] of one element: `xs.splice(start, 1)`.
pub fn drop_at<B: SeqBuf>(target: &mut B, start: i32) {
    let start = from_end(start, target.size());
    if start < target.size() {
        target.take(start);
    }
}

/// [`splice()`] where nothing reads the result.
pub fn replace_range<B: SeqBuf, I: Items<B::Item>>(
    target: &mut B,
    start: i32,
    delete_count: i32,
    items: I,
) {
    let (start, count) = splice_range(target.size(), start, delete_count);
    let items = items.into_iter();
    target.expect_room(count, items.len());
    target.drop_range(start, count);
    target.put_all(start, items);
}

/// [`replace_range`] that removes nothing and inserts one element: `xs.splice(start, 0, value)`.
pub fn put_at<B: SeqBuf>(target: &mut B, start: i32, value: B::Item) {
    let start = from_end(start, target.size());
    target.put(start, value);
}

/// Adds `items` behind the last element: `xs.splice(xs.length, 0, ...items)`.
pub fn append<B: SeqBuf, I: Items<B::Item>>(target: &mut B, items: I) {
    let items = items.into_iter();
    target.expect_room(0, items.len());
    target.put_all_last(items);
}

/// Removes every element and keeps the storage.
#[inline]
pub fn clear<B: SeqBuf>(target: &mut B) {
    target.keep_first(0);
}

/// std `truncate(xs, length)`: keeps the first `length` elements; a negative length keeps none.
#[inline]
pub fn truncate<B: SeqBuf>(target: &mut B, length: i32) {
    target.keep_first(non_negative(length));
}

/// `xs.reverse()`.
#[inline]
pub fn reverse<T>(target: &mut [T]) {
    target.reverse();
}

/// Exchanges two elements. Nothing happens when an index is outside the array.
pub fn swap<T>(target: &mut [T], a: i32, b: i32) {
    let inside = |index: i32| {
        usize::try_from(index)
            .ok()
            .filter(|index| *index < target.len())
    };
    if let (Some(a), Some(b)) = (inside(a), inside(b)) {
        target.swap(a, b);
    }
}

/// The declared capacity of a `Cap` value: elements of an array, bytes of a string.
#[inline]
pub fn capacity<C: Capacity>(_: &C) -> i32 {
    C::CAPACITY as i32
}
