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
    /// A write to an array beyond its length.
    IndexOutOfRange,
    /// Recursion deeper than the configured limit.
    RecursionLimit,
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
            Reason::IndexOutOfRange => "index out of range",
            Reason::RecursionLimit => "recursion limit",
            Reason::Throw => "exception",
        }
    }
}

/// Stops the program. A panic carries the text, so the panic handler of the host decides
/// what happens next: the message of a `throw`, or the text of the reason when `message` is
/// empty.
#[cold]
#[track_caller]
pub fn stop(reason: Reason, message: &str) -> ! {
    let text = if message.is_empty() {
        reason.text()
    } else {
        message
    };
    panic!("{text}")
}
