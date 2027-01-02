//! Runtime library of programs compiled by MicroTS.
//!
//! The compiler emits direct calls of the functions of this crate. Each module implements
//! one group of the runtime operations of the compiler's `mir/rtops.ts`; the function of
//! the operation `text.indexOf` is `text::index_of`, and so on. The behaviour of an
//! operation is that of the JavaScript operation it stands for, with the differences
//! stated at the function.
//!
//! # Representation of types
//!
//! | MicroTS | Rust |
//! |---|---|
//! | `string` | [`Text`], lent as [`Str`] |
//! | `T[]` | `Vec<T>`, lent as `&[T]` |
//! | `Cap<T[], N>`, `Cap<string, N>` | `heapless::Vec<T, N>`, [`Cap<N>`](Cap) |
//! | `[T, T, T]` | `[T; 3]` |
//! | `T \| undefined` | `Option<T>` |
//! | `void` | `()` |
//! | numeric aliases | the Rust type of the same name |
//!
//! # Traits of generated types
//!
//! Generated structs and enums with fields implement [`val::JsEq`], [`val::JsDefault`] and
//! `canon::Canon` field by field, each where the program uses it. A generated enum without
//! fields implements [`val::JsEnum`], and [`js_enum!`] derives those three traits and
//! [`text::JsDisplay`] from it. A newtype forwards the traits to the value it holds.
//!
//! Generated code names this crate and `core` only: [`vec!`], [`String`] and [`Vec`] are
//! exported again here.
//!
//! # Panics
//!
//! [`trap::stop`] and [`trap::throw`] are panics. No other function panics on a value of its
//! parameter types, with these exceptions: a result larger than the heap; an argument for
//! which JavaScript throws (a radix outside 2..=36 in [`text::from_int_radix`], a negative
//! count in [`text::repeat`], `digits` outside 0..=100 in [`text::to_fixed`]); an index
//! outside the string in [`text::char_code_at`]; a write past the capacity of a
//! `heapless` buffer in a development build ([`seq::capacity_exceeded`]); and in [`coll`] a
//! position that is not one of the columns (`remove`, `take`, `unpin_take`) and a walk that is
//! closed (`step`, `close`).
//!
//! # Targets without native 32-bit atomics
//!
//! `heapless` refers to atomics. A target without 32-bit compare-and-swap takes them from
//! `portable-atomic`, and the host selects the implementation: the `critical-section`
//! feature of this crate together with a `critical-section` provider, or a
//! `portable-atomic` cfg such as `portable_atomic_unsafe_assume_single_core`.
#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

#[cfg(feature = "canon")]
pub mod canon;
pub mod coll;
mod forms;
pub mod host;
mod index;
pub mod json;
pub mod link;
pub mod math;
pub mod num;
pub mod seq;
pub mod stack;
pub mod text;
pub mod trap;
pub mod txt;
pub mod val;

pub use alloc::{string::String, vec, vec::Vec};
pub use forms::{Cap, Str, Text, from_utf8, lend, lend_cap, lit, utf8};
pub use heapless;
pub use host::Host;
pub use link::{Link, Nest};

mod sealed {
    /// Implemented by the types the numeric and buffer traits of this crate accept.
    pub trait Sealed {}
}
