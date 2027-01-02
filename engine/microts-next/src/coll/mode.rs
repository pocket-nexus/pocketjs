//! What a program does to a table besides plain edits. The mode is a type, so that a table pays
//! for walks and pins only where the program uses them.

use alloc::vec::Vec;

use crate::trap::{Reason, stop};

/// The mode of a table: [`Fixed`], [`Walked`] or [`Pinned`]. Each holds the state of the one
/// before it, so the mode of a table with several uses is the greatest of them.
pub trait Mode {
    /// No walk, no pin and no removed entry.
    const NEW: Self;

    /// An edit must leave every entry at its position.
    #[inline]
    fn holds(&self) -> bool {
        false
    }
    /// The positions of the removed entries that are still in the columns, ascending.
    #[inline]
    fn marks(&self) -> &[u16] {
        &[]
    }
    /// Adds a position to [`marks`](Mode::marks).
    #[inline]
    fn mark(&mut self, _: usize) {}
    /// Adds every position below `len` to [`marks`](Mode::marks).
    #[inline]
    fn mark_all(&mut self, _: usize) {}
    /// The entry at a position left the columns, and those after it moved down by one.
    #[inline]
    fn shifted(&mut self, _: usize) {}
    /// Every entry left the columns.
    #[inline]
    fn cleared(&mut self) {}
}

/// A table without walks and pins.
#[derive(Clone, Copy, Debug, Default)]
pub struct Fixed;
impl Mode for Fixed {
    const NEW: Self = Self;
}

/// A table with registered walks.
#[derive(Debug)]
pub struct Walked {
    walks: Walks,
}
impl Mode for Walked {
    const NEW: Self = Self { walks: Walks::NEW };

    fn shifted(&mut self, at: usize) {
        self.walks.shifted(at);
    }
    fn cleared(&mut self) {
        self.walks.cleared();
    }
}

/// A table with registered walks and pins.
#[derive(Debug)]
pub struct Pinned {
    walks: Walks,
    pins: u32,
    marks: Vec<u16>,
}
impl Mode for Pinned {
    const NEW: Self = Self {
        walks: Walks::NEW,
        pins: 0,
        marks: Vec::new(),
    };

    #[inline]
    fn holds(&self) -> bool {
        self.pins > 0
    }
    #[inline]
    fn marks(&self) -> &[u16] {
        &self.marks
    }
    fn mark(&mut self, at: usize) {
        if let Err(slot) = self.marks.binary_search(&(at as u16)) {
            self.marks.insert(slot, at as u16);
        }
    }
    fn mark_all(&mut self, len: usize) {
        self.marks.clear();
        self.marks.extend((0..len).map(|at| at as u16));
    }
    fn shifted(&mut self, at: usize) {
        self.walks.shifted(at);
    }
    fn cleared(&mut self) {
        self.walks.cleared();
    }
}

/// A mode with walks.
pub trait Walking: Mode {
    /// The walks of the table.
    fn walks(&mut self) -> &mut Walks;
}
impl Walking for Walked {
    #[inline]
    fn walks(&mut self) -> &mut Walks {
        &mut self.walks
    }
}
impl Walking for Pinned {
    #[inline]
    fn walks(&mut self) -> &mut Walks {
        &mut self.walks
    }
}

/// A mode whose table never holds a removed entry: an entry can be moved out by position.
pub trait Unpinned: Mode {}
impl Unpinned for Fixed {}
impl Unpinned for Walked {}

/// A mode with pins.
pub trait Pinning: Walking {
    /// Takes a pin.
    fn pin(&mut self);
    /// Ends a pin. Traps when none is held.
    fn unpin(&mut self);
    /// Takes the mark out when there is one and no other.
    fn only_mark(&mut self) -> Option<u16>;
    /// Moves the walks down by the marks before each, and drops the marks.
    fn swept(&mut self);
}
impl Pinning for Pinned {
    #[inline]
    fn pin(&mut self) {
        self.pins += 1;
    }
    #[inline]
    fn unpin(&mut self) {
        let Some(pins) = self.pins.checked_sub(1) else {
            stop(Reason::Unreachable);
        };
        self.pins = pins;
    }
    fn only_mark(&mut self) -> Option<u16> {
        let one = self.marks.len() == 1;
        one.then(|| self.marks.pop()).flatten()
    }
    fn swept(&mut self) {
        for position in self.walks.running() {
            // A walk stands at most behind the last entry, which fits `u16`.
            *position -= u32::from(rank(&self.marks, *position as u16));
        }
        self.marks.clear();
    }
}

/// An open walk of a table, from [`Keys::open`](super::Keys::open) to
/// [`Keys::close`](super::Keys::close).
#[derive(Clone, Copy, Debug)]
pub struct Walk(u32);

/// The position each open walk visits next, or one of the two values below.
#[derive(Debug)]
pub struct Walks(Vec<u32>);

/// The walk passed the last entry and stays finished, whatever is added later.
const FINISHED: u32 = u32::MAX;
/// The walk is closed, and a walk opened after it is still open.
const CLOSED: u32 = u32::MAX - 1;

impl Walks {
    const NEW: Self = Self(Vec::new());

    pub(super) fn open(&mut self) -> Walk {
        self.0.push(0);
        Walk(self.0.len() as u32 - 1)
    }
    /// A closed walk at the end of the list leaves it, so the list is as long as the number of
    /// walks opened since the oldest open one and not closed in order.
    pub(super) fn close(&mut self, walk: Walk) {
        self.0[walk.0 as usize] = CLOSED;
        while self.0.last() == Some(&CLOSED) {
            self.0.pop();
        }
    }
    pub(super) fn position(&self, walk: Walk) -> Option<usize> {
        let position = self.0[walk.0 as usize];
        (position < CLOSED).then_some(position as usize)
    }
    /// The walk visited the entry at a position, or no entry was left.
    pub(super) fn visited(&mut self, walk: Walk, at: Option<usize>) {
        self.0[walk.0 as usize] = at.map_or(FINISHED, |at| at as u32 + 1);
    }
    fn running(&mut self) -> impl Iterator<Item = &mut u32> {
        self.0.iter_mut().filter(|position| **position < CLOSED)
    }
    fn shifted(&mut self, at: usize) {
        for position in self.running() {
            *position -= u32::from(*position > at as u32);
        }
    }
    fn cleared(&mut self) {
        for position in self.running() {
            *position = 0;
        }
    }
}

/// The number of marks below a position: what the position moves down when their entries leave.
#[inline]
pub(super) fn rank(marks: &[u16], position: u16) -> u16 {
    marks.partition_point(|mark| *mark < position) as u16
}

#[cfg(test)]
mod tests {
    use super::{CLOSED, FINISHED, Walks};

    /// The list holds the walks since the oldest open one, and is empty when none is open.
    #[test]
    fn closed_walks_leave_the_list() {
        let mut walks = Walks::NEW;
        let (a, b, c) = (walks.open(), walks.open(), walks.open());
        walks.close(b);
        assert_eq!(walks.0, [0, CLOSED, 0]);
        walks.close(c);
        assert_eq!(walks.0, [0]);
        let d = walks.open();
        walks.close(a);
        assert_eq!(walks.0, [CLOSED, 0]);
        walks.close(d);
        assert!(walks.0.is_empty());
    }

    /// An edit of the table moves the walks that run, and no other.
    #[test]
    fn an_edit_leaves_closed_and_finished_walks() {
        let mut walks = Walks::NEW;
        let (closed, finished, running) = (walks.open(), walks.open(), walks.open());
        walks.visited(finished, None);
        walks.visited(running, Some(4));
        walks.close(closed);
        walks.shifted(1);
        assert_eq!(walks.0, [CLOSED, FINISHED, 4]);
        walks.cleared();
        assert_eq!(walks.0, [CLOSED, FINISHED, 0]);
        assert_eq!(walks.position(closed), None);
        walks.close(finished);
        walks.close(running);
        assert!(walks.0.is_empty());
    }
}
