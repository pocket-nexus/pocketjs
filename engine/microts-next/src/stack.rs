//! The limit of the stack.
//!
//! A program that recurses without an end, or over a value nested deeper than the stack
//! holds, stops with [`Reason::RecursionLimit`]. Generated code calls [`check`] at the entry
//! of each function that can run again before an earlier call of it has returned, and in each
//! walk over a value whose type holds itself. All other code has a stack depth that is known
//! when the program is built.
//!
//! # What the host gives
//!
//! **The host calls [`set_floor`] once, before it creates the application**, on the stack the
//! application runs on. The floor is the lowest address of that stack plus a *room* for what is
//! used below the floor. A host that catches the panic of a stop also calls
//! [`trap::caught`](crate::trap::caught).
//!
//! **Without a floor no check fires**, and such a recursion ends where the target stops it: at
//! a guard page, or in the memory below the stack.
//!
//! # The room
//!
//! **A check runs when its function has its frame.** A check that passes right above the floor
//! is followed by all that its function calls, and the function that stops has its whole frame
//! below the floor. The room holds the larger of
//!
//! - the largest frame of a function with a check, and the stop below it;
//! - the deepest chain of calls that starts at a function with a check and has none below it:
//!   helpers, operations of this crate, the release of a value. The sort of an array is such a
//!   chain: its depth is the logarithm of the length, and the comparison it calls can be a
//!   function with a check, whose frame then counts to the chain,
//!
//! and with it what the host needs there: the frames of interrupts, where they use the same
//! stack, the panic handler, and the unwinder where a panic unwinds.
//!
//! **No figure holds for every program**, because rustc lays out the frames. Two examples on a
//! Cortex-M4 (`opt-level = "s"`, LTO, abort on a panic): recursions whose functions keep a few
//! numbers and arrays used 100 to 164 bytes below the floor; a search that keeps eight objects
//! of 256 bytes in each call used 4,068.
//!
//! The compiler reports no frame sizes. A port has these ways to choose a room:
//!
//! - **A guard below the stack**: a region of the memory protection unit, or a layout that puts
//!   the stack at the start of the RAM. A room that is too small then ends in a fault and not
//!   in a write to other memory. This is the one that does not depend on the program.
//! - The stack sizes of rustc (`-Z emit-stack-sizes`, which needs a nightly toolchain) with a
//!   tool that adds them up along the calls.
//! - Measurement: fill the stack with a pattern, run the deepest recursion, and read how far
//!   the pattern is overwritten.

#[cfg(target_has_atomic = "32")]
use core::sync::atomic::{AtomicUsize, Ordering};
#[cfg(not(target_has_atomic = "32"))]
use portable_atomic::{AtomicUsize, Ordering};

use crate::trap::{self, Reason, stop};

/// No address is below 0.
static FLOOR: AtomicUsize = AtomicUsize::new(0);

/// States the lowest address the frame of a function with a check may have.
///
/// A host that knows the size of its stack and not its address takes [`here`] at the start of
/// the stack and subtracts.
pub fn set_floor(address: usize) {
    trap::caught();
    FLOOR.store(address, Ordering::Relaxed);
}

/// An address in the frame of the caller.
#[inline(always)]
pub fn here() -> usize {
    let local = 0u8;
    (&raw const local).addr()
}

/// The stack has reached the floor.
#[inline(always)]
pub(crate) fn is_spent() -> bool {
    here() < FLOOR.load(Ordering::Relaxed)
}

/// Stops the program when the stack has reached the floor. It does so during a stop as well:
/// no release calls a function of the program.
#[inline(always)]
pub fn check() {
    if is_spent() {
        exceeded()
    }
}

#[cold]
#[inline(never)]
pub(crate) fn exceeded() -> ! {
    stop(Reason::RecursionLimit)
}
