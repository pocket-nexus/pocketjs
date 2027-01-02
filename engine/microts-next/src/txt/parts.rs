//! Conversion of values to text as `String(value)`, template literals and `+` do it.

use alloc::vec::Vec;

use super::lent::{Str, View};
use super::number::{Digits, Long, Short};
use super::owned::{Text, utf16_len};
use crate::sealed::Sealed;

/// What a part adds to a text. Parts are measured before the first is written, so that the text
/// takes its room once and with the right width.
///
/// It tells two equal texts of different widths apart, so nothing outside the module can read it
/// or compare it. A part that holds other parts adds their sizes with [`and`](Size::and).
///
/// ```compile_fail,E0616
/// use microts::txt::{Part, Str};
/// Part::size(&Str::lit("a")).wide;
/// ```
#[derive(Clone, Copy)]
pub struct Size {
    pub(super) units: usize,
    /// The part can have a unit above 0x7F.
    pub(super) wide: bool,
}

impl Size {
    pub const NONE: Self = Size {
        units: 0,
        wide: false,
    };

    /// Two parts together.
    #[inline]
    #[must_use]
    pub const fn and(self, other: Self) -> Self {
        Size {
            units: self.units.saturating_add(other.units),
            wide: self.wide || other.wide,
        }
    }
}

/// What parts are written to: a [`Text`], or the UTF-8 text of the host.
pub trait Sink {
    fn text(&mut self, text: Str);

    /// The text of a number.
    fn digits<const N: usize>(&mut self, digits: &Digits<N>);

    /// A part that is UTF-8 already: a literal of a template that only the host reads.
    fn utf8(&mut self, text: &str) {
        if text.is_ascii() {
            self.text(Str(View::Ascii(text)));
        } else {
            self.text(Text::converted(text).lend());
        }
    }
}

impl Sink for Text {
    #[inline]
    fn text(&mut self, text: Str) {
        self.push(text);
    }
    #[inline]
    fn digits<const N: usize>(&mut self, digits: &Digits<N>) {
        self.push_digits(digits.bytes());
    }
}

impl Text {
    /// Appends a text in UTF-8.
    pub(super) fn push_utf8(&mut self, text: &str) {
        Sink::utf8(self, text);
    }
}

/// A value whose text is known: a text, the digits of a number, or several parts.
pub trait Part {
    /// The exact number of units, and whether one can be above 0x7F.
    fn size(&self) -> Size;
    fn write<S: Sink>(&self, out: &mut S);
}

impl Part for Str<'_> {
    #[inline]
    fn size(&self) -> Size {
        Str::size(*self)
    }
    #[inline]
    fn write<S: Sink>(&self, out: &mut S) {
        out.text(*self);
    }
}
impl Part for &str {
    fn size(&self) -> Size {
        Size {
            units: utf16_len(self),
            wide: !self.is_ascii(),
        }
    }
    #[inline]
    fn write<S: Sink>(&self, out: &mut S) {
        out.utf8(self);
    }
}
/// A value or `undefined`.
impl<P: Part> Part for Option<P> {
    fn size(&self) -> Size {
        self.as_ref().map_or(Str::size(UNDEFINED), P::size)
    }
    fn write<S: Sink>(&self, out: &mut S) {
        match self {
            Some(part) => part.write(out),
            None => out.text(UNDEFINED),
        }
    }
}
const UNDEFINED: Str = Str::lit("undefined");
const COMMA: Str = Str::lit(",");

/// The text JavaScript gives a value in a template literal or a string concatenation.
///
/// | Value | Text |
/// |---|---|
/// | integer | decimal digits |
/// | float | `Number.prototype.toString` |
/// | `Option` | the value, or `undefined` |
/// | array, tuple | the elements joined with `,`; an absent element is empty |
/// | enum without fields | its name |
///
/// **An `f32` prints the shortest text that reads back as the same `f32`.** The guest
/// holds an `f32` in a double. The two texts are equal for a value the author wrote
/// (`0.1`); a value the guest rounded with `f32(x)` prints there with the digits of the
/// double (`0.10000000149011612`) and here as `0.1`.
pub trait JsDisplay {
    /// The text, or what it takes to write it. A number has its digits here, on the stack, so a
    /// part is converted once although it is measured and then written.
    type Ready<'a>: Part
    where
        Self: 'a;

    fn ready(&self) -> Self::Ready<'_>;

    /// The value as an element of `Array.prototype.join`, where an absent one is empty.
    #[inline]
    fn element(&self) -> Option<Self::Ready<'_>> {
        Some(self.ready())
    }
}

macro_rules! lent {
    ($([$($generics:tt)*] $ty:ty, $ready:ty, $value:ident => $text:expr;)*) => { $(
        impl<$($generics)*> JsDisplay for $ty {
            type Ready<'a> = $ready where Self: 'a;
            #[inline]
            fn ready(&self) -> Self::Ready<'_> {
                let $value = self;
                $text
            }
        }
    )* };
}
lent! {
    [] Text, Str<'a>, value => value.lend();
    ['t] Str<'t>, Str<'a>, value => *value;
    [const N: usize] super::Cap<N>, Str<'a>, value => value.lend();
    [] str, &'a str, value => value;
    [] bool, Str<'static>, value => if *value { const { Str::lit("true") } } else { const { Str::lit("false") } };
    [] core::convert::Infallible, Str<'static>, value => match *value {};
    [T: JsDisplay] [T], Rows<'a, T>, value => Rows::new(value);
    [T: JsDisplay] Vec<T>, Rows<'a, T>, value => Rows::new(value);
    [T: JsDisplay, const N: usize] [T; N], Rows<'a, T>, value => Rows::new(value);
    [T: JsDisplay, const N: usize] heapless::Vec<T, N>, Rows<'a, T>, value => Rows::new(value);
}

macro_rules! number {
    ($($ready:ident: $($ty:ty)*;)*) => { $($(
        impl JsDisplay for $ty {
            type Ready<'a> = $ready;
            #[inline]
            fn ready(&self) -> $ready {
                $ready::from(*self)
            }
        }
    )*)* };
}
number! {
    Short: i8 i16 i32 u8 u16 u32;
    Long: i64 u64 usize f32 f64;
}

impl JsDisplay for () {
    type Ready<'a> = Str<'static>;
    #[inline]
    fn ready(&self) -> Str<'static> {
        UNDEFINED
    }
    #[inline]
    fn element(&self) -> Option<Str<'static>> {
        None
    }
}
impl<T: JsDisplay> JsDisplay for Option<T> {
    type Ready<'a>
        = Option<T::Ready<'a>>
    where
        Self: 'a;
    #[inline]
    fn ready(&self) -> Self::Ready<'_> {
        self.as_ref().map(T::ready)
    }
    #[inline]
    fn element(&self) -> Option<Self::Ready<'_>> {
        self.as_ref().and_then(T::element).map(Some)
    }
}

/// The elements of an array with a separator between them. The number of elements is not known to
/// the compiler, so each is converted for the measure and again for the text.
pub struct Rows<'a, T> {
    items: &'a [T],
    separator: Str<'a>,
}
impl<'a, T> Rows<'a, T> {
    fn new(items: &'a [T]) -> Self {
        Rows {
            items,
            separator: COMMA,
        }
    }
}
impl<T: JsDisplay> Part for Rows<'_, T> {
    #[inline(never)]
    fn size(&self) -> Size {
        let mut size = Size::NONE;
        for (index, item) in self.items.iter().enumerate() {
            if index > 0 {
                size = size.and(Str::size(self.separator));
            }
            if let Some(item) = item.element() {
                size = size.and(item.size());
            }
        }
        size
    }
    #[inline(never)]
    fn write<S: Sink>(&self, out: &mut S) {
        for (index, item) in self.items.iter().enumerate() {
            if index > 0 {
                out.text(self.separator);
            }
            if let Some(item) = item.element() {
                item.write(out);
            }
        }
    }
}

/// `items.join(separator)`.
pub fn join<T: JsDisplay>(items: &[T], separator: Str) -> Text {
    concatenated(&Rows { items, separator })
}

/// An element of a tuple: empty when it is absent.
pub struct Element<P>(Option<P>);
impl<P: Part> Part for Element<P> {
    #[inline]
    fn size(&self) -> Size {
        self.0.as_ref().map_or(Size::NONE, P::size)
    }
    #[inline]
    fn write<S: Sink>(&self, out: &mut S) {
        if let Some(part) = &self.0 {
            part.write(out);
        }
    }
}

/// The elements of a tuple with commas between them.
pub struct Row<P>(P);

/// The operands of [`format`], [`append`] and [`line`](super::line): a tuple of 1 to 12
/// references. [`Group`] holds more.
pub trait FormatParts {
    type Ready<'a>: Part
    where
        Self: 'a;
    fn ready(&self) -> Self::Ready<'_>;
}

macro_rules! tuples {
    ($($first:ident $($name:ident)*;)*) => { $(
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first: Part, $($name: Part),*> Part for ($first, $($name,)*) {
            #[inline]
            fn size(&self) -> Size {
                let ($first, $($name,)*) = self;
                $first.size() $(.and($name.size()))*
            }
            #[inline]
            fn write<Out: Sink>(&self, out: &mut Out) {
                let ($first, $($name,)*) = self;
                $first.write(out);
                $($name.write(out);)*
            }
        }
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first: Part, $($name: Part),*> Part for Row<(Element<$first>, $(Element<$name>,)*)> {
            fn size(&self) -> Size {
                let ($first, $($name,)*) = &self.0;
                $first.size() $(.and(Str::size(COMMA)).and($name.size()))*
            }
            fn write<Out: Sink>(&self, out: &mut Out) {
                let ($first, $($name,)*) = &self.0;
                $first.write(out);
                $(out.text(COMMA); $name.write(out);)*
            }
        }
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<$first: JsDisplay, $($name: JsDisplay),*> JsDisplay for ($first, $($name,)*) {
            type Ready<'a> = Row<(Element<$first::Ready<'a>>, $(Element<$name::Ready<'a>>,)*)> where Self: 'a;
            fn ready(&self) -> Self::Ready<'_> {
                let ($first, $($name,)*) = self;
                Row((Element($first.element()), $(Element($name.element()),)*))
            }
        }
        #[allow(non_snake_case, reason = "the type parameter names the element")]
        impl<'p, $first: JsDisplay + ?Sized, $($name: JsDisplay + ?Sized),*> FormatParts for (&'p $first, $(&'p $name,)*) {
            type Ready<'a> = ($first::Ready<'a>, $($name::Ready<'a>,)*) where Self: 'a;
            #[inline]
            fn ready(&self) -> Self::Ready<'_> {
                let ($first, $($name,)*) = self;
                ($first.ready(), $($name.ready(),)*)
            }
        }
    )* };
}
tuples! {
    A;
    A B;
    A B C;
    A B C D;
    A B C D E;
    A B C D E F;
    A B C D E F G;
    A B C D E F G H;
    A B C D E F G H I;
    A B C D E F G H I J;
    A B C D E F G H I J K;
    A B C D E F G H I J K L;
}

/// Parts as a new text, in one allocation.
fn concatenated<P: Part>(parts: &P) -> Text {
    let mut out = Text::with_room(parts.size());
    parts.write(&mut out);
    out
}

/// A new text of every operand, as a template literal concatenates them:
/// `format((&name, &Str::lit(": "), &count))`. It is allocated once.
pub fn format<P: FormatParts>(parts: P) -> Text {
    concatenated(&parts.ready())
}

/// A text that grows: [`Text`], and [`Cap`](super::Cap) under the rule of
/// [`cap_from`](super::cap_from).
pub trait TextBuf: Sealed {
    fn append_parts<P: FormatParts>(&mut self, parts: P);
}
impl Sealed for Text {}
impl<const N: usize> Sealed for super::Cap<N> {}
impl TextBuf for Text {
    #[inline]
    fn append_parts<P: FormatParts>(&mut self, parts: P) {
        let parts = parts.ready();
        self.reserve(parts.size());
        parts.write(self);
    }
}

/// Appends the text of every operand to `out`: the room is made once, and it doubles when it
/// grows.
#[inline]
pub fn append<B: TextBuf, P: FormatParts>(out: &mut B, parts: P) {
    out.append_parts(parts);
}

/// Several operands as one, for a call of [`format`] or [`append`] with more than 12:
/// `format((&a, &Group((&b, &c))))`.
pub struct Group<P>(pub P);
impl<P: FormatParts> JsDisplay for Group<P> {
    type Ready<'a>
        = P::Ready<'a>
    where
        Self: 'a;
    #[inline]
    fn ready(&self) -> Self::Ready<'_> {
        self.0.ready()
    }
}
