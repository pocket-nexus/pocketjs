//! Comparison, search and split.

use alloc::vec::Vec;
use core::cmp::Ordering;

use super::lent::{Str, View};
use super::owned::Text;
use super::read::Position;
use crate::index::non_negative;

/// `a === b`.
#[inline]
pub fn eq(a: Str, b: Str) -> bool {
    a == b
}

/// Order by units, the order of `<` in JavaScript. `as i32` gives the negative, zero or positive
/// number of `text.compare`.
#[inline]
pub fn compare(a: Str, b: Str) -> Ordering {
    a.cmp(&b)
}

impl Str<'_> {
    /// The first match at or after `from`. An empty pattern matches at every place up to the end
    /// of the text.
    pub(super) fn find(self, pattern: Str, from: usize) -> Option<usize> {
        match self.0 {
            View::Ascii(ascii) => find(ascii.as_bytes(), pattern, from),
            View::Wide(units) => find(units, pattern, from),
        }
    }
}

/// The unit at a place is the start of a match whose first unit has been compared.
#[inline]
fn goes_on<T: Copy + Into<u16>>(text: &[T], pattern: Str, at: usize) -> bool {
    (1..pattern.len()).all(|i| text.get(at + i).map(|unit| (*unit).into()) == pattern.get(i))
}

#[inline(never)]
fn find<T: Copy + Into<u16>>(text: &[T], pattern: Str, from: usize) -> Option<usize> {
    let Some(first) = pattern.get(0) else {
        return (from <= text.len()).then_some(from);
    };
    let units = (from..).zip(text.get(from..)?);
    units
        .filter(|(_, unit)| (**unit).into() == first)
        .map(|(at, _)| at)
        .find(|at| goes_on(text, pattern, *at))
}

/// The last match that starts at or before `last`.
#[inline(never)]
fn find_last<T: Copy + Into<u16>>(text: &[T], pattern: Str, last: usize) -> Option<usize> {
    let Some(first) = pattern.get(0) else {
        return Some(last);
    };
    let units = text.get(..=last)?.iter().enumerate().rev();
    units
        .filter(|(_, unit)| (**unit).into() == first)
        .map(|(at, _)| at)
        .find(|at| goes_on(text, pattern, *at))
}

/// `text.indexOf(pattern, position)`; -1 when absent.
pub fn index_of(text: Str, pattern: Str, position: i32) -> i32 {
    let from = non_negative(position).min(text.len());
    text.find(pattern, from).map_or(-1, |at| at as i32)
}

/// `text.lastIndexOf(pattern, position)`: the last match that starts at or before the
/// position; -1 when absent.
#[inline]
pub fn last_index_of<P: Position>(text: Str, pattern: Str, position: P) -> i32 {
    last_index(text, pattern, position.last())
}

#[inline(never)]
fn last_index(text: Str, pattern: Str, position: i32) -> i32 {
    let Some(last) = text.len().checked_sub(pattern.len()) else {
        return -1;
    };
    let last = non_negative(position).min(last);
    let at = match text.0 {
        View::Ascii(ascii) => find_last(ascii.as_bytes(), pattern, last),
        View::Wide(units) => find_last(units, pattern, last),
    };
    at.map_or(-1, |at| at as i32)
}

/// `text.includes(pattern, position)`.
pub fn includes(text: Str, pattern: Str, position: i32) -> bool {
    index_of(text, pattern, position) >= 0
}

/// `text.startsWith(pattern, position)`.
pub fn starts_with(text: Str, pattern: Str, position: i32) -> bool {
    let from = non_negative(position).min(text.len());
    // Most texts that do not match differ in the first unit.
    let Some(first) = pattern.get(0) else {
        return true;
    };
    text.get(from) == Some(first) && text.part(from, from + pattern.len()) == pattern
}

/// `text.endsWith(pattern, end)`.
pub fn ends_with(text: Str, pattern: Str, end: i32) -> bool {
    let end = non_negative(end).min(text.len());
    end.checked_sub(pattern.len())
        .is_some_and(|from| text.part(from, end) == pattern)
}

/// The pieces of a text: see [`split`].
#[derive(Clone)]
pub struct Split<'a, 'p> {
    /// What follows the last separator; `None` after the last piece.
    rest: Option<Str<'a>>,
    separator: Str<'p>,
}

impl<'a> Iterator for Split<'a, '_> {
    type Item = Str<'a>;

    #[inline(never)]
    fn next(&mut self) -> Option<Str<'a>> {
        let rest = self.rest?;
        let found = if self.separator.is_empty() {
            // Each unit is a piece, and there is none after the last unit.
            (rest.len() > 1).then_some(1)
        } else {
            rest.find(self.separator, 0)
        };
        self.rest = found.map(|at| rest.rest(at + self.separator.len()));
        Some(found.map_or(rest, |at| rest.part(0, at)))
    }
}

/// `text.split(separator)`, one piece at a time. An empty separator gives one piece for each
/// unit.
pub fn split<'a, 'p>(text: Str<'a>, separator: Str<'p>) -> Split<'a, 'p> {
    let none = text.is_empty() && separator.is_empty();
    Split {
        rest: (!none).then_some(text),
        separator,
    }
}

/// `text.split(separator)` as an array of parts of the text: one allocation.
pub fn split_lent<'a>(text: Str<'a>, separator: Str) -> Vec<Str<'a>> {
    let pieces = split(text, separator);
    let mut out = Vec::with_capacity(pieces.clone().count());
    out.extend(pieces);
    out
}

/// `text.split(separator)` as an array of texts.
pub fn split_kept(text: Str, separator: Str) -> Vec<Text> {
    let pieces = split(text, separator);
    let mut out = Vec::with_capacity(pieces.clone().count());
    out.extend(pieces.map(Str::to_text));
    out
}
