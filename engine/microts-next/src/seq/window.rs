//! Writes to ranges and rectangles of an array.
//!
//! A range outside the array is clipped. Row `r` of a rectangle is the range that starts at
//! `start + r * stride`; rows are clipped one by one, in row order, so a stride smaller
//! than the width lets a later row overwrite an earlier one.
//!
//! The `skip` operand of a copy is a value that is not copied: where the source holds it,
//! the target keeps its element. Comparison is [`JsEq::js_eq`], so NaN is always copied.

use alloc::borrow::ToOwned;

use crate::val::JsEq;

/// An index computed from `i32` operands.
type Index = i64;

/// The first index of row `row`. The product of two `i32` fits `i64` with room for the sum.
fn row_start(start: i32, stride: i32, row: i32) -> Index {
    Index::from(start) + Index::from(row) * Index::from(stride)
}

fn fill<T: Clone, V: ToOwned<Owned = T> + ?Sized>(
    target: &mut [T],
    start: Index,
    end: Index,
    value: &V,
) {
    let clip = |index: Index| index.clamp(0, target.len() as Index) as usize;
    let (start, end) = (clip(start), clip(end));
    if let Some(window) = target
        .get_mut(start..end)
        .filter(|window| !window.is_empty())
    {
        window.fill(value.to_owned());
    }
}

/// std `fillRange(target, start, end, value)`: each element of `start..end` becomes a copy
/// of `value`, which is lent: a `&str` for strings, a slice for arrays. A negative bound is 0.
pub fn fill_range<T: Clone, V: ToOwned<Owned = T> + ?Sized>(
    target: &mut [T],
    start: i32,
    end: i32,
    value: &V,
) {
    fill(target, start.into(), end.into(), value);
}

/// std `fillRect(target, start, stride, width, height, value)`.
pub fn fill_rect<T: Clone, V: ToOwned<Owned = T> + ?Sized>(
    target: &mut [T],
    start: i32,
    stride: i32,
    width: i32,
    height: i32,
    value: &V,
) {
    for row in 0..height {
        let first = row_start(start, stride, row);
        fill(target, first, first + Index::from(width), value);
    }
}

/// Clips a copy of `count` elements to both arrays. Clipping the front of one side moves
/// the other side by the same distance.
fn clip(
    target_len: usize,
    to: Index,
    source_len: usize,
    from: Index,
    count: i32,
) -> Option<(usize, usize, usize)> {
    let skipped = 0.max(-to).max(-from);
    let (to, from) = (to + skipped, from + skipped);
    let count = (Index::from(count) - skipped)
        .min(source_len as Index - from)
        .min(target_len as Index - to);
    (count > 0).then_some((to as usize, from as usize, count as usize))
}

fn copy<T: Clone + JsEq>(
    target: &mut [T],
    to: Index,
    source: &[T],
    from: Index,
    count: i32,
    skip: Option<&T>,
) {
    let Some((to, from, count)) = clip(target.len(), to, source.len(), from, count) else {
        return;
    };
    let (target, source) = (&mut target[to..to + count], &source[from..from + count]);
    match skip {
        None => target.clone_from_slice(source),
        Some(skip) => {
            for (slot, value) in target.iter_mut().zip(source) {
                if !value.js_eq(skip) {
                    slot.clone_from(value);
                }
            }
        }
    }
}

/// std `copyRange(target, targetStart, source, sourceStart, count, skip?)` between two
/// arrays.
pub fn copy_range<T: Clone + JsEq>(
    target: &mut [T],
    target_start: i32,
    source: &[T],
    source_start: i32,
    count: i32,
    skip: Option<&T>,
) {
    copy(
        target,
        target_start.into(),
        source,
        source_start.into(),
        count,
        skip,
    );
}

/// [`copy_range`] within one array: the elements written are those the array held before
/// the call.
pub fn copy_range_within<T: Clone + JsEq>(
    items: &mut [T],
    target_start: i32,
    source_start: i32,
    count: i32,
    skip: Option<&T>,
) {
    let len = items.len();
    let Some((to, from, count)) = clip(len, target_start.into(), len, source_start.into(), count)
    else {
        return;
    };
    let mut copy_one = |offset: usize| {
        let value = &items[from + offset];
        if !skip.is_some_and(|skip| value.js_eq(skip)) {
            items[to + offset] = value.clone();
        }
    };
    // The order writes an element after the copy has read it.
    if to <= from {
        (0..count).for_each(&mut copy_one);
    } else {
        (0..count).rev().for_each(&mut copy_one);
    }
}

/// std `copyRect(target, targetStart, targetStride, source, sourceStart, sourceStride,
/// width, height, skip?)` between two arrays.
#[allow(
    clippy::too_many_arguments,
    reason = "the operands of the std function"
)]
pub fn copy_rect<T: Clone + JsEq>(
    target: &mut [T],
    target_start: i32,
    target_stride: i32,
    source: &[T],
    source_start: i32,
    source_stride: i32,
    width: i32,
    height: i32,
    skip: Option<&T>,
) {
    for row in 0..height {
        let to = row_start(target_start, target_stride, row);
        let from = row_start(source_start, source_stride, row);
        copy(target, to, source, from, width, skip);
    }
}

/// [`copy_rect`] within one array. Every row is read before any is written, from a copy of
/// the array: with two strides no order of the rows is right for every rectangle.
#[allow(
    clippy::too_many_arguments,
    reason = "the operands of the std function"
)]
pub fn copy_rect_within<T: Clone + JsEq>(
    items: &mut [T],
    target_start: i32,
    target_stride: i32,
    source_start: i32,
    source_stride: i32,
    width: i32,
    height: i32,
    skip: Option<&T>,
) {
    let source = items.to_vec();
    copy_rect(
        items,
        target_start,
        target_stride,
        &source,
        source_start,
        source_stride,
        width,
        height,
        skip,
    );
}
