//! The root of a crate that is checked and never run: the modules of generated code stand
//! behind it, and name it `microts`. Its texts are types of its own. Such a type has no
//! method, no operator, no `Deref`, no conversion and no implementation of a trait of the
//! standard library but `Clone` and `Default`, which every value of a program can need, and the functions over texts take nothing else. Everything
//! without a text is the runtime crate itself.
#![allow(warnings)]

extern crate alloc;
extern crate self as microts;

pub use alloc::{vec, vec::Vec};
pub use runtime::{canon, heapless, link, math, stack, Link, Nest};

/// The names the forms of texts have here. None of them is a name of the runtime crate.
pub mod opaque {
    #[derive(Clone, Default)]
    pub struct Owned(());
    #[derive(Clone, Copy)]
    pub struct Lent<'a>(&'a ());
    #[derive(Clone)]
    pub struct Short<const N: usize>(());
    /// What the host takes.
    #[derive(Clone, Copy)]
    pub struct Bytes<'a>(&'a ());
    /// The output of the test harness holds no text of the program.
    pub type Buffer = alloc::string::String;

    pub const fn literal(_: &'static str) -> Lent<'static> { Lent(&()) }
    pub const fn bytes_literal(_: &'static str) -> Bytes<'static> { Bytes(&()) }
    pub fn lend(_: &Owned) -> Lent<'_> { todo!() }
    pub fn lend_short<const N: usize>(_: &Short<N>) -> Lent<'_> { todo!() }
    pub fn bytes(_: Lent<'_>) -> Bytes<'_> { todo!() }
    pub fn copy(_: Lent<'_>) -> Owned { todo!() }
    pub const fn empty() -> Owned { Owned(()) }
    pub fn same(_: Lent<'_>, _: Lent<'_>) -> bool { todo!() }
    impl<const N: usize> Short<N> {
        pub const fn new() -> Self { Self(()) }
    }
}
use opaque::{Bytes, Lent, Owned, Short};

pub trait Host {
    fn log(&mut self, message: Bytes<'_>);
    fn random(&mut self) -> f64;
    fn now(&self) -> f64;
}

pub mod trap {
    pub use runtime::trap::*;
    pub fn throw(_: super::Bytes<'_>) -> ! { todo!() }
}

/// Functions with the given signatures.
macro_rules! functions {
    ($($name:ident($($operand:ty),*) -> $ret:ty;)*) => { $(
        pub fn $name($(_: $operand),*) -> $ret { todo!() }
    )* };
}

pub mod num {
    use super::Lent;
    pub use runtime::num::*;
    functions! {
        parse_int(Lent<'_>, i32) -> f64;
        parse_float(Lent<'_>) -> f64;
        from_string(Lent<'_>) -> f64;
    }
}

pub mod text {
    use super::val::JsEnum;
    use super::{Lent, Owned, Short, Vec, heapless};
    use core::cmp::Ordering;
    pub use runtime::text::END;

    functions! {
        eq(Lent<'_>, Lent<'_>) -> bool;
        compare(Lent<'_>, Lent<'_>) -> Ordering;
        length(Lent<'_>) -> i32;
        code_point_count(Lent<'_>) -> i32;
        code_points(Lent<'_>) -> Vec<i32>;
        chars(Lent<'_>) -> Vec<Owned>;
        at(Lent<'_>, i32) -> Option<Owned>;
        char_at(Lent<'_>, i32) -> Owned;
        char_code_at(Lent<'_>, i32) -> i32;
        code_point_at(Lent<'_>, i32) -> Option<i32>;
        slice(Lent<'_>, i32, i32) -> Owned;
        substring(Lent<'_>, i32, i32) -> Owned;
        index_of(Lent<'_>, Lent<'_>, i32) -> i32;
        last_index_of(Lent<'_>, Lent<'_>, i32) -> i32;
        includes(Lent<'_>, Lent<'_>, i32) -> bool;
        starts_with(Lent<'_>, Lent<'_>, i32) -> bool;
        ends_with(Lent<'_>, Lent<'_>, i32) -> bool;
        split(Lent<'_>, Lent<'_>) -> Vec<Owned>;
        to_upper_case(Lent<'_>) -> Owned;
        to_lower_case(Lent<'_>) -> Owned;
        trim(Lent<'_>) -> Owned;
        trim_start(Lent<'_>) -> Owned;
        trim_end(Lent<'_>) -> Owned;
        pad_start(Lent<'_>, i32, Lent<'_>) -> Owned;
        pad_end(Lent<'_>, i32, Lent<'_>) -> Owned;
        repeat(Lent<'_>, i32) -> Owned;
        replace(Lent<'_>, Lent<'_>, Lent<'_>) -> Owned;
        replace_all(Lent<'_>, Lent<'_>, Lent<'_>) -> Owned;
        from_code_point(i32) -> Owned;
        from_char_code(i32) -> Owned;
    }
    pub fn from_int_radix<T: runtime::num::Int>(_: T, _: i32) -> Owned { todo!() }
    pub fn to_fixed<T: runtime::num::Float>(_: T, _: i32) -> Owned { todo!() }
    pub fn cap_from<const N: usize>(_: Lent<'_>) -> Short<N> { todo!() }
    pub fn enum_name<E: JsEnum>(_: E) -> Lent<'static> { todo!() }

    pub trait JsDisplay {
        fn fmt_js(&self, out: &mut Owned);
        fn fmt_element(&self, _: &mut Owned) { todo!() }
        fn reserve_hint(&self) -> usize { todo!() }
    }
    macro_rules! displayed {
        ($([$($generics:tt)*] $ty:ty;)*) => { $(
            impl<$($generics)*> JsDisplay for $ty {
                fn fmt_js(&self, _: &mut Owned) { todo!() }
            }
        )* };
    }
    displayed! {
        [] i8; [] i16; [] i32; [] i64; [] isize; [] u8; [] u16; [] u32; [] u64; [] usize;
        [] f32; [] f64; [] bool; [] (); [] core::convert::Infallible;
        [] Owned; [] Lent<'_>; [const N: usize] Short<N>;
        [T: JsDisplay] Option<T>; [T: JsDisplay] [T]; [T: JsDisplay] Vec<T>;
        [T: JsDisplay, const N: usize] heapless::Vec<T, N>; [T: JsDisplay, const N: usize] [T; N];
        [P: FormatParts] Group<P>;
    }

    pub trait FormatParts {}
    macro_rules! tuples {
        ($first:ident $($name:ident)*) => {
            impl<$first: JsDisplay, $($name: JsDisplay),*> JsDisplay for ($first, $($name,)*) {
                fn fmt_js(&self, _: &mut Owned) { todo!() }
            }
            impl<$first: JsDisplay + ?Sized, $($name: JsDisplay + ?Sized),*> FormatParts for (&$first, $(&$name,)*) {}
            tuples! { $($name)* }
        };
        () => {};
    }
    tuples! { A B C D E F G H I J K L }

    pub struct Group<P>(pub P);
    pub trait TextBuf {}
    impl TextBuf for Owned {}
    impl<const N: usize> TextBuf for Short<N> {}
    pub fn format<P: FormatParts>(_: P) -> Owned { todo!() }
    pub fn append<B: TextBuf, P: FormatParts>(_: &mut B, _: P) { todo!() }
}

pub mod seq {
    use super::{Lent, Owned, Short, Vec, heapless, text::JsDisplay};
    pub use runtime::seq::*;

    pub trait Room {}
    impl<const N: usize> Room for Short<N> {}
    impl<T, const N: usize> Room for heapless::Vec<T, N> {}
    pub fn capacity<B: Room>(_: &B) -> i32 { todo!() }

    pub fn join<T: JsDisplay>(_: &[T], _: Lent<'_>) -> Owned { todo!() }

    /// A lent value of which an array keeps a copy.
    pub trait Kept<T> {}
    impl<T: Clone> Kept<T> for T {}
    impl<T: Clone> Kept<Vec<T>> for [T] {}
    impl Kept<Owned> for Lent<'_> {}
    pub fn filled<T: Clone, V: Kept<T> + ?Sized>(_: i32, _: &V) -> Vec<T> { todo!() }
    pub fn fill_range<T: Clone, V: Kept<T> + ?Sized>(_: &mut [T], _: i32, _: i32, _: &V) { todo!() }
    pub fn fill_rect<T: Clone, V: Kept<T> + ?Sized>(_: &mut [T], _: i32, _: i32, _: i32, _: i32, _: &V) { todo!() }
}

pub mod val {
    use super::{Lent, Owned, Short};
    pub use runtime::val::*;

    pub trait JsEnum: Copy + PartialEq {
        const FIRST: Self;
        fn name(self) -> Lent<'static>;
        fn is_string(self) -> bool { todo!() }
    }

    macro_rules! compared {
        ($([$($generics:tt)*] $a:ty, $b:ty;)*) => { $(
            impl<$($generics)*> JsEq<$b> for $a {
                fn js_eq(&self, _: &$b) -> bool { todo!() }
            }
        )* };
    }
    compared! {
        [] Owned, Owned;
        ['a] Owned, Lent<'a>;
        ['a] Lent<'a>, Owned;
        ['a, 'b] Lent<'a>, Lent<'b>;
        [const N: usize] Short<N>, Owned;
        ['a, const N: usize] Short<N>, Lent<'a>;
        [const N: usize, const M: usize] Short<N>, Short<M>;
    }
    impl JsDefault for Owned { fn js_default() -> Self { todo!() } }
    impl JsDefault for Lent<'_> { fn js_default() -> Self { todo!() } }
    impl<const N: usize> JsDefault for Short<N> { fn js_default() -> Self { todo!() } }
}

impl canon::Canon for Owned { fn canon(&self, _: &mut opaque::Buffer) { todo!() } }
impl canon::Canon for Lent<'_> { fn canon(&self, _: &mut opaque::Buffer) { todo!() } }
impl<const N: usize> canon::Canon for Short<N> { fn canon(&self, _: &mut opaque::Buffer) { todo!() } }

#[macro_export]
macro_rules! js_enum {
    ($ty:ty) => {
        impl $crate::val::JsEq for $ty { fn js_eq(&self, _: &Self) -> bool { todo!() } }
        impl $crate::val::JsDefault for $ty { fn js_default() -> Self { todo!() } }
        impl $crate::text::JsDisplay for $ty { fn fmt_js(&self, _: &mut $crate::opaque::Owned) { todo!() } }
        impl $crate::canon::Canon for $ty { fn canon(&self, _: &mut $crate::opaque::Buffer) { todo!() } }
    };
}

