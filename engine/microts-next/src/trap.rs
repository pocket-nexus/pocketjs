//! Traps: the defined way in which a program stops.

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
    /// Recursion deeper than the configured limit.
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
    panic!("{message}")
}
