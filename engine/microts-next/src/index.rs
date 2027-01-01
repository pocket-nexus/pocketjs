//! Index arguments: JavaScript integers that may be negative or past the end.

/// The position an index denotes in a sequence of `len` elements when a negative index
/// counts from the end (`slice`, `at`, `splice`). The result is in `0..=len`.
pub(crate) fn from_end(index: i32, len: usize) -> usize {
    if index < 0 {
        len.saturating_sub(index.unsigned_abs() as usize)
    } else {
        (index as usize).min(len)
    }
}

/// The index as an unsigned count; a negative index is 0.
pub(crate) fn non_negative(index: i32) -> usize {
    index.max(0) as usize
}
