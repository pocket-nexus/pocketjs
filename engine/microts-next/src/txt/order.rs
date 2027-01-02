//! Equality, order and hash by units, and the traits of the crate that follow from them.

use core::cmp::Ordering;
use core::hash::{Hash, Hasher};

use super::cap::Cap;
use super::lent::{Str, View};
use super::owned::{Repr, Text};
use crate::coll::Key;
use crate::val::{JsDefault, JsEq};

impl Str<'_> {
    /// Equality of two texts of one length.
    #[inline(never)]
    pub(super) fn same(self, other: Str) -> bool {
        match (self.0, other.0) {
            (View::Ascii(a), View::Ascii(b)) => a == b,
            (View::Wide(a), View::Wide(b)) => a == b,
            (View::Ascii(ascii), View::Wide(units)) | (View::Wide(units), View::Ascii(ascii)) => {
                let bytes = ascii.as_bytes().iter().map(|byte| u16::from(*byte));
                bytes.zip(units).all(|(a, b)| a == *b)
            }
        }
    }
}

impl PartialEq<Str<'_>> for Str<'_> {
    #[inline]
    fn eq(&self, other: &Str) -> bool {
        self.len() == other.len() && self.same(*other)
    }
}
impl Eq for Str<'_> {}

impl Ord for Str<'_> {
    #[inline(never)]
    fn cmp(&self, other: &Self) -> Ordering {
        fn mixed(ascii: &str, units: &[u16]) -> Ordering {
            let bytes = ascii.bytes().map(u16::from);
            bytes.cmp(units.iter().copied())
        }
        match (self.0, other.0) {
            (View::Ascii(a), View::Ascii(b)) => a.cmp(b),
            (View::Wide(a), View::Wide(b)) => a.cmp(b),
            (View::Ascii(a), View::Wide(b)) => mixed(a, b),
            (View::Wide(a), View::Ascii(b)) => mixed(b, a).reverse(),
        }
    }
}
impl PartialOrd for Str<'_> {
    #[inline]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// The units and their number: equal texts of two widths have one hash.
impl Hash for Str<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        for unit in self.units() {
            state.write_u16(unit);
        }
        state.write_usize(self.len());
    }
}

impl PartialEq for Text {
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        self.lend() == other.lend()
    }
}
impl PartialEq<Str<'_>> for Text {
    #[inline]
    fn eq(&self, other: &Str) -> bool {
        self.lend() == *other
    }
}
impl PartialEq<Text> for Str<'_> {
    #[inline]
    fn eq(&self, other: &Text) -> bool {
        *self == other.lend()
    }
}
impl Eq for Text {}
impl Ord for Text {
    #[inline]
    fn cmp(&self, other: &Self) -> Ordering {
        self.lend().cmp(&other.lend())
    }
}
impl PartialOrd for Text {
    #[inline]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Hash for Text {
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.lend().hash(state);
    }
}

/// The shorter text first, then by units. The length decides most steps of a search without a
/// read of the text.
impl Key for Text {
    type Lent<'a> = Str<'a>;

    #[inline]
    fn store(lent: Str) -> Self {
        lent.to_text()
    }
    #[inline]
    fn adopt(self) -> Self {
        self
    }
    #[inline]
    fn lend(&self) -> Str<'_> {
        Text::lend(self)
    }
    #[inline]
    fn probe(lent: Self::Lent<'_>) -> impl Fn(&Self) -> Ordering {
        move |stored| match (&stored.0, lent.0) {
            // Two texts of one width, the usual case, are compared in place.
            (Repr::Ascii(stored), View::Ascii(lent)) => {
                let lengths = stored.len().cmp(&lent.len());
                lengths.then_with(|| stored.as_bytes().cmp(lent.as_bytes()))
            }
            (Repr::Wide(stored), View::Wide(lent)) => {
                let lengths = stored.len().cmp(&lent.len());
                lengths.then_with(|| stored.units().cmp(lent))
            }
            _ => {
                let stored = stored.lend();
                let lengths = stored.len().cmp(&lent.len());
                lengths.then_with(|| stored.cmp(&lent))
            }
        }
    }
}

macro_rules! equality {
    ($([$($generics:tt)*] $a:ty, $b:ty;)*) => { $(
        impl<$($generics)*> JsEq<$b> for $a {
            #[inline]
            fn js_eq(&self, other: &$b) -> bool { self.lend() == other.lend() }
        }
    )* };
}
impl<'a> Str<'a> {
    /// The text itself, as [`Text::lend`] gives one.
    #[inline]
    pub(super) const fn lend(self) -> Str<'a> {
        self
    }
}
equality! {
    [] Text, Text;
    ['a] Text, Str<'a>;
    ['a] Str<'a>, Text;
    ['a, 'b] Str<'a>, Str<'b>;
    ['a, const N: usize] Cap<N>, Str<'a>;
    [const N: usize, const M: usize] Cap<N>, Cap<M>;
}

impl JsDefault for Text {
    #[inline]
    fn js_default() -> Self {
        Text::EMPTY
    }
}
impl JsDefault for Str<'_> {
    #[inline]
    fn js_default() -> Self {
        Str::EMPTY
    }
}
impl<const N: usize> JsDefault for Cap<N> {
    #[inline]
    fn js_default() -> Self {
        Cap::new()
    }
}
