//! The names generated code has for a text: the two types, and the functions between them.
//! Generated code uses a text through these names and the functions of [`text`](crate::text)
//! alone, so its source does not depend on how a text is stored.

/// A text that owns its content.
pub type Text = alloc::string::String;

/// A text that is lent: the operand of every function about texts.
pub type Str<'a> = &'a str;

/// A text in the variable itself, with room for `N` bytes.
pub type Cap<const N: usize> = heapless::String<N>;

/// A text of the program.
#[inline]
pub const fn lit(text: &'static str) -> Str<'static> {
    text
}

/// An owned text, lent.
#[inline]
pub fn lend(text: &Text) -> Str<'_> {
    text
}

/// A text in a variable, lent.
#[inline]
pub fn lend_cap<const N: usize>(text: &Cap<N>) -> Str<'_> {
    text
}

/// A text in UTF-8, as [`Host`](crate::Host) and [`trap::throw`](crate::trap::throw) take one.
#[inline]
pub const fn utf8(text: Str<'_>) -> &str {
    text
}

/// A text that the host returns.
#[inline]
pub const fn from_utf8(text: alloc::string::String) -> Text {
    text
}
