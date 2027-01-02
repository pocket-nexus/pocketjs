//! Traps: the defined way in which a program stops.
//!
//! # A host that unwinds
//!
//! Where a panic unwinds, it releases the values of the frames it leaves, and a second panic
//! in a release ends the process. **A stop raises no second one**: from a stop until
//! [`caught`], a release that reaches the floor of the [`stack`](crate::stack) leaks the rest
//! of its value and ends. A build that aborts on a panic has no code for this.

use core::sync::atomic::{AtomicBool, Ordering};

/// A stop has begun, and the host has not said that it is over.
static STOPPING: AtomicBool = AtomicBool::new(false);

/// Called before each panic of this crate.
#[inline]
pub(crate) fn begin() {
    if cfg!(panic = "unwind") {
        STOPPING.store(true, Ordering::Relaxed);
    }
}

#[inline]
pub(crate) fn is_stopping() -> bool {
    cfg!(panic = "unwind") && STOPPING.load(Ordering::Relaxed)
}

/// The stop is over.
///
/// **A host that catches the panic calls this before it runs the application again.** Without
/// the call a later release that reaches the floor leaks where it has to stop the program;
/// the functions of the program stop at the floor in either case.
#[inline]
pub fn caught() {
    if cfg!(panic = "unwind") {
        STOPPING.store(false, Ordering::Relaxed);
    }
}

/// Why a program stops.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// Control reached a point the type checker excludes.
    Unreachable,
    /// A `!` assertion met an absent value.
    AssertPresent,
    /// An `as` assertion met a value outside the target type.
    AssertVariant,
    /// A type predicate stated a type that the value does not have.
    NarrowingMismatch,
    /// A write to an array beyond its length.
    IndexOutOfRange,
    /// The stack reached the floor the host gave ([`stack`](crate::stack)).
    RecursionLimit,
    /// One item more than a table with positions of 16 bits holds.
    StateLimit,
    /// A `throw` statement.
    Throw,
}

impl Reason {
    /// The text of a trap without a message of its own.
    pub const fn text(self) -> &'static str {
        match self {
            Reason::Unreachable => "unreachable code",
            Reason::AssertPresent => "the asserted value is absent",
            Reason::AssertVariant => "the asserted value has another type",
            Reason::NarrowingMismatch => "a type predicate stated another type",
            Reason::IndexOutOfRange => "index out of range",
            Reason::RecursionLimit => "recursion limit",
            Reason::StateLimit => "more than 65535 items in one table",
            Reason::Throw => "exception",
        }
    }
}

/// Stops the program. A panic carries the text of the reason, so the panic handler of the
/// host decides what happens next.
///
/// A call passes one number and no position in the source: a program has one such call for
/// each access it tests.
#[cold]
#[inline(never)]
pub fn stop(reason: Reason) -> ! {
    begin();
    panic!("{}", reason.text())
}

/// Stops the program for a `throw` with a message. An empty one is replaced by the text of
/// the reason.
#[cold]
#[inline(never)]
pub fn throw(message: &str) -> ! {
    if message.is_empty() {
        stop(Reason::Throw)
    }
    begin();
    panic!("{message}")
}
