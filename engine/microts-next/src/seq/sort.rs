//! The stable sort of `Array.prototype.sort`.
//!
//! The comparison is code of the application, which JavaScript does not require to be a total
//! order: `() => random() - 0.5` shuffles. **The sort ends and keeps every element for any
//! comparison.** `slice::sort_by` can panic for one that is not a total order. The algorithm
//! is that of Go's `sort.Stable`: insertion sort of blocks, then SymMerge (Kim and Kutzner,
//! 2004), which merges in place by rotation. It allocates nothing and its stack depth is the
//! logarithm of the length.

use crate::num::Number;

const BLOCK: usize = 20;

/// `xs.sort(compare)`. `compare(a, b)` is negative when `a` sorts before `b`. NaN counts as 0.
pub fn sort_by<T, N: Number>(items: &mut [T], mut compare: impl FnMut(&T, &T) -> N) {
    sort(items, &mut |a, b| compare(a, b).negative());
}

fn sort<T>(items: &mut [T], less: &mut impl FnMut(&T, &T) -> bool) {
    for block in items.chunks_mut(BLOCK) {
        insertion_sort(block, less);
    }
    let mut sorted = BLOCK;
    while sorted < items.len() {
        for pair in items.chunks_mut(2 * sorted) {
            if pair.len() > sorted {
                merge(pair, sorted, less);
            }
        }
        sorted *= 2;
    }
}

fn insertion_sort<T>(items: &mut [T], less: &mut impl FnMut(&T, &T) -> bool) {
    for end in 1..items.len() {
        let mut at = end;
        while at > 0 && less(&items[at], &items[at - 1]) {
            items.swap(at, at - 1);
            at -= 1;
        }
    }
}

/// The first index in `low..high` for which `goes_right` is false.
fn search(mut low: usize, mut high: usize, mut goes_right: impl FnMut(usize) -> bool) -> usize {
    while low < high {
        let middle = low + (high - low) / 2;
        if goes_right(middle) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    low
}

/// Merges the sorted parts `..middle` and `middle..`, neither of which is empty.
fn merge<T>(items: &mut [T], middle: usize, less: &mut impl FnMut(&T, &T) -> bool) {
    let len = items.len();
    if middle == 1 {
        let to = search(1, len, |at| less(&items[at], &items[0]));
        items[..to].rotate_left(1);
        return;
    }
    if len - middle == 1 {
        let to = search(0, middle, |at| !less(&items[middle], &items[at]));
        items[to..].rotate_right(1);
        return;
    }
    let half = len / 2;
    let sum = half + middle;
    let (low, high) = if middle > half {
        (sum - len, half)
    } else {
        (0, middle)
    };
    let start = search(low, high, |at| !less(&items[sum - 1 - at], &items[at]));
    let end = sum - start;
    if start < middle && middle < end {
        items[start..end].rotate_left(middle - start);
    }
    let (left, right) = items.split_at_mut(half);
    if 0 < start && start < half {
        merge(left, start, less);
    }
    if half < end && end < len {
        merge(right, end - half, less);
    }
}
