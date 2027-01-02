//! Storage of the types that hold themselves.
//!
//! A chain of objects built in a loop is as long as the heap allows. The release that rustc
//! writes for `Option<Box<Node>>` has one stack frame for each object of it, and so has the
//! one for an array in the elements of an array. Generated code stores such a part in a
//! [`Link`] or a [`Nest`], and **the release of either is a loop**: its stack depth does not
//! depend on the value.
//!
//! # The release
//!
//! A *place* is a part of a value where a value of the group can be: an `Option<Link<Node, _>>`,
//! the content of a required `Link`, an array. A group is the set of types that hold each
//! other, and the generated type `L` has one list for each type of place in the group. The
//! list runs through the values themselves: a value with a place of its own type
//! ([`Place::next`]) keeps the rest of the list there.
//!
//! [`drain`] moves the values of a place to the list: the first one takes the list into its
//! `next`, and what was there takes its place. Each turn moves one value for good.
//! [`advance`] takes the first value off a list and drains all its places, and the value is
//! then dropped with nothing of the group inside. So every value is moved twice, and the
//! work is linear. **A release does not allocate**: a device frees memory when it is short of it.
//!
//! Some types of place have values that lead to others of the type and have no such place of
//! their own ([`Place::own`]): two unions whose variants hold each other in turn, or arrays
//! of two types. The `next` of such a value is in the values it holds: at the places of the
//! other types, [`through`] looks for it. A value where that finds none is drained where it
//! is ([`Place::rest`]).
//!
//! # The depth of the stack
//!
//! The release is a loop, whose stack depth the types give, for a group
//!
//! - whose values always have a place of their own type,
//! - of two types of place, or
//! - of more that hold each other in a ring.
//!
//! In a group of three or more types of place that is no ring, a value without a `next` can
//! hold one that comes back to its type. Its `rest` then goes through [`nested`], which checks
//! the stack: a value that is nested deeper than it allows stops the program with
//! `RecursionLimit`. What is left of the value is then leaked, where a host unwinds: its
//! release would stop again at each of the values inside. During a stop that has begun
//! elsewhere, `nested` leaks such a value and does not stop.
//!
//! # Copy, comparison, text
//!
//! [`Clone`] and [`JsEq`] follow `next` in a loop and recurse into the other places. A
//! recursion checks the stack ([`stack::check`](crate::stack::check)) at each `Link` and
//! each `Nest` it enters.

use alloc::boxed::Box;
use core::marker::PhantomData;
use core::mem::{ManuallyDrop, forget, replace};
use core::ops::{Deref, DerefMut};

use crate::val::{JsDefault, JsEq};
use crate::{stack, trap};

/// The lists of a group of types that hold each other. Generated.
pub trait Lists: Sized {
    /// Every list is None: a hollow value can have a nest of its own, whose release would
    /// make lists again.
    fn new() -> Self;
    /// Takes one value off a list and drains it. False when every list is empty.
    fn advance(&mut self) -> bool;
}

/// What a [`Link`] or a [`Nest`] with a content of the type `T` needs. Generated.
pub trait Holds<T>: Lists {
    /// A value that holds nothing of the group. It takes the place of a value that is moved out.
    fn hollow() -> T;
    /// Drains every place of the value.
    fn open(value: &mut T, lists: &mut Self);
}

/// A type of place. Generated.
pub trait Place<L>: Sized {
    fn hollow() -> Self;
    /// A place of the same type in the value that is here. None for a hollow one.
    fn own(&mut self) -> Option<&mut Self>;
    /// The place that keeps the rest of a list: `own`, or one in the values that are held here.
    #[inline]
    fn next(&mut self) -> Option<&mut Self> {
        self.own()
    }
    /// Drains every place of the value that is here.
    fn open(&mut self, lists: &mut L);
    /// The list of this type of place. None when it is empty.
    fn list(lists: &mut L) -> &mut Option<Self>;
    /// Drains the other places of a value without a `next`. A type of place whose values have
    /// a place of their own type whenever they have one at all does nothing here.
    #[inline]
    fn rest(&mut self, _: &mut L) {}
}

/// A type of place whose values lead to a place of the type `M`. Generated.
pub trait Leads<M, L>: Place<L> {
    /// A place of the type `M` in the value that is here, or in the values it holds.
    fn slot(&mut self) -> Option<&mut M>;
}

/// The first place of the type `M` behind a place of another type. It follows the values
/// that [`drain`] moves away one after the other, so what is left when it finds none has
/// no place of the type `M`.
pub fn through<S: Leads<M, L>, M, L>(place: &mut S) -> Option<&mut M> {
    let mut at = place;
    while at.slot().is_none() {
        at = at.own()?;
    }
    at.slot()
}

/// Moves the values of a place to the lists.
pub fn drain<M: Place<L>, L>(place: &mut M, lists: &mut L) {
    while place.next().is_some() {
        let mut first = replace(place, M::hollow());
        let list = M::list(lists);
        if let Some(next) = first.next() {
            *place = replace(next, list.take().unwrap_or_else(M::hollow));
        }
        *list = Some(first);
    }
    place.rest(lists);
}

/// Takes the first value off the list of a type of place. False when the list is empty.
pub fn advance<M: Place<L>, L>(lists: &mut L) -> bool {
    let Some(first) = M::list(lists).take() else {
        return false;
    };
    let mut first = ManuallyDrop::new(first);
    // The last value of a list has a hollow one behind it.
    if let Some(next) = first.next()
        && next.next().is_some()
    {
        *M::list(lists) = Some(replace(next, M::hollow()));
    }
    first.open(lists);
    drop(ManuallyDrop::into_inner(first));
    true
}

/// [`Place::rest`] of a type of place whose values can come back to it.
pub fn nested<M: Place<L>, L>(place: &mut M, lists: &mut L) {
    if stack::is_spent() {
        if !trap::is_stopping() {
            stack::exceeded()
        }
        forget(replace(place, M::hollow()));
        return;
    }
    place.open(lists);
}

/// Not inlined: a program has one copy for each content, whatever the number of releases.
#[inline(never)]
fn release<T, L: Holds<T>>(value: &mut T) {
    // All lists are empty at the end.
    let mut lists = ManuallyDrop::new(L::new());
    #[cfg(panic = "unwind")]
    let mut taken = ManuallyDrop::new(replace(value, L::hollow()));
    #[cfg(panic = "unwind")]
    let value = &mut *taken;
    L::open(value, &mut lists);
    while lists.advance() {}
    #[cfg(panic = "unwind")]
    drop(ManuallyDrop::into_inner(taken));
}

/// A box on a cycle of a type: the field of a type that holds itself.
pub struct Link<T, L: Holds<T>>(pub Box<T>, PhantomData<L>);

impl<T, L: Holds<T>> Link<T, L> {
    #[inline]
    pub fn new(value: T) -> Self {
        Link(Box::new(value), PhantomData)
    }

    /// The content. The box is released.
    #[inline]
    pub fn into_inner(mut self) -> T {
        replace(&mut *self.0, L::hollow())
    }
}
impl<T, L: Holds<T>> Drop for Link<T, L> {
    fn drop(&mut self) {
        release::<T, L>(&mut self.0);
    }
}
impl<T, L: Holds<T>> Deref for Link<T, L> {
    type Target = T;
    #[inline]
    fn deref(&self) -> &T {
        &self.0
    }
}
impl<T, L: Holds<T>> DerefMut for Link<T, L> {
    #[inline]
    fn deref_mut(&mut self) -> &mut T {
        &mut self.0
    }
}

/// A field that has an array on a cycle of a type, as `children: Node[]` in `Node`.
pub struct Nest<T, L: Holds<T>>(pub T, PhantomData<L>);

impl<T, L: Holds<T>> Nest<T, L> {
    #[inline]
    pub const fn new(value: T) -> Self {
        Nest(value, PhantomData)
    }

    /// The content.
    #[inline]
    pub fn into_inner(mut self) -> T {
        replace(&mut self.0, L::hollow())
    }
}
impl<T, L: Holds<T>> Drop for Nest<T, L> {
    fn drop(&mut self) {
        release::<T, L>(&mut self.0);
    }
}
impl<T, L: Holds<T>> Deref for Nest<T, L> {
    type Target = T;
    #[inline]
    fn deref(&self) -> &T {
        &self.0
    }
}
impl<T, L: Holds<T>> DerefMut for Nest<T, L> {
    #[inline]
    fn deref_mut(&mut self) -> &mut T {
        &mut self.0
    }
}

// ---------------------------------------------------------------- copy and comparison

/// The copy of the content of a [`Link`]. Generated.
pub trait Copies<T>: Holds<T> {
    fn copy(value: &T) -> T;
}

/// The comparison of the contents of two [`Link`]s. Generated.
pub trait Compares<T>: Holds<T> {
    fn equal(a: &T, b: &T) -> bool;
}

/// A type of place that a copy and a comparison follow in a loop. Generated.
pub trait Chain<L>: Place<L> {
    /// As [`Place::next`].
    fn peek(&self) -> Option<&Self>;
}

pub trait CopyChain<L>: Chain<L> {
    /// A copy of the value that is here, with a hollow `next`.
    fn shell(&self) -> Self;
}

pub trait CompareChain<L>: Chain<L> {
    /// The values are equal, whatever is in their `next`.
    fn alike(&self, other: &Self) -> bool;
}

/// Copies what follows `from`, a `next`, to the `next` of the copy.
pub fn copy_chain<M: CopyChain<L>, L>(mut from: Option<&M>, mut to: Option<&mut M>) {
    while let (Some(source), Some(target)) = (from, to) {
        *target = source.shell();
        from = source.peek();
        to = target.own();
    }
}

/// Compares what follows two values whose own parts are equal.
///
/// The comparison that leads here has tested whether the two are one place. They are not, and
/// two places have no part in common, so the loop has no such test.
pub fn equal_chains<M: CompareChain<L>, L>(mut a: Option<&M>, mut b: Option<&M>) -> bool {
    while let (Some(left), Some(right)) = (a, b) {
        if !left.alike(right) {
            return false;
        }
        a = left.peek();
        b = right.peek();
    }
    a.is_none() == b.is_none()
}

impl<T, L: Copies<T>> Clone for Link<T, L> {
    fn clone(&self) -> Self {
        stack::check();
        Link::new(L::copy(&self.0))
    }
}
impl<T: Clone, L: Holds<T>> Clone for Nest<T, L> {
    fn clone(&self) -> Self {
        stack::check();
        Nest::new(self.0.clone())
    }
}

impl<T, L: Compares<T>> JsEq for Link<T, L> {
    fn js_eq(&self, other: &Self) -> bool {
        if core::ptr::eq(self, other) {
            return true;
        }
        stack::check();
        L::equal(&self.0, &other.0)
    }
}
impl<T: JsEq, L: Holds<T>> JsEq for Nest<T, L> {
    fn js_eq(&self, other: &Self) -> bool {
        if core::ptr::eq(self, other) {
            return true;
        }
        stack::check();
        self.0.js_eq(&other.0)
    }
}

impl<T: JsDefault, L: Holds<T>> JsDefault for Nest<T, L> {
    #[inline]
    fn js_default() -> Self {
        Nest::new(T::js_default())
    }
}
