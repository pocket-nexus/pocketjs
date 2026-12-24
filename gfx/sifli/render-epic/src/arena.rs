//! Windows of the scratch planes.
//!
//! A window is free until a command reads it. The arena hands out one plane
//! from front to back, then turns to the other one, which is free again once
//! the last command that reads it completed.

use crate::cmd::{MaskId, MaskRef};

/// Scratch planes the arena alternates between, so the CPU composes in one
/// while commands read the other.
const PLANES: u8 = 2;

/// A band shorter than this does not end a plane, unless it ends its run.
const MIN_ROWS: u32 = 8;

/// Bytes of a plane row that holds `bytes` bytes. Rows and windows begin at
/// multiples of four.
pub(crate) const fn stride(bytes: u32) -> u32 {
    bytes.next_multiple_of(4)
}

/// Scratch space for some rows of a run.
#[derive(Clone, Copy)]
pub(crate) struct Window {
    pub at: MaskRef,
    pub rows: u32,
    /// The command to complete before the window is written.
    pub after: u32,
}

pub(crate) struct Arena {
    /// Bytes per plane.
    capacity: u32,
    plane: u8,
    /// Bytes handed out of the current plane.
    used: u32,
    /// Commands submitted up to the last one that reads each plane.
    readers: [u32; PLANES as usize],
}

impl Arena {
    /// Both planes free: no command is in flight.
    pub fn new(capacity: u32) -> Self {
        Self {
            capacity,
            plane: 0,
            used: 0,
            readers: [0; PLANES as usize],
        }
    }

    /// Take space for up to `rows` rows of `stride` bytes, a multiple of
    /// four. `None` when a plane holds no such row.
    pub fn take(&mut self, stride: u32, rows: u32) -> Option<Window> {
        let mut fit = (self.capacity - self.used) / stride;
        let mut after = 0;
        if fit < rows.min(MIN_ROWS) {
            fit = self.capacity / stride;
            if fit == 0 {
                return None;
            }
            self.plane = (self.plane + 1) % PLANES;
            self.used = 0;
            after = self.readers[self.plane as usize];
        }
        let rows = rows.min(fit);
        let offset = self.used;
        self.used += stride * rows;
        Some(Window {
            at: MaskRef {
                mask: MaskId(self.plane),
                offset,
                stride,
            },
            rows,
            after,
        })
    }

    /// Record that the last of `submitted` commands reads the current plane.
    pub fn read(&mut self, submitted: u32) {
        self.readers[self.plane as usize] = submitted;
    }
}
