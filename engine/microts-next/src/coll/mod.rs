//! `coll.*`: the keyed collections `Map`, `Set` and `Record`.
//!
//! # The table
//!
//! [`Keys`] is the key column with its search. A [`Set`] is this column, and a [`Map`] adds one
//! of values. Both columns are dense and in insertion order, and they are two fields, so a loop
//! over the entries lends the keys shared and the values exclusive. All code that searches
//! exists once per key type, whatever the value types are.
//!
//! Searches, positions, walks and the start of a pin are operations of the field `keys` of both
//! types. The operations that add or remove an entry are those of the collection, because they
//! change every column.
//!
//! A search reads a permutation of the positions that sorts the keys. There is no hash, and no
//! size at which the representation changes.
//!
//! `Record<string, T>` is `Map<String, T>` and `Record<number, T>` is a map with number keys:
//! [`Keys::property_order`] enumerates them as an object, at the time of the enumeration.
//! Insertion never moves an entry for the sake of that order. [`property_name`] is the key of
//! `o[5]` in a record of strings.
//!
//! | Operation | Cost for n entries |
//! |---|---|
//! | search, replace | log n comparisons |
//! | insert | a search, and a move of up to n positions of 2 bytes |
//! | remove | a pass over n positions, and a move of the entries after the removed one |
//! | one step of a loop | constant |
//! | `clear` | constant, and the drop of the entries; under a pin a pass over them |
//! | end of the last pin | as a removal for one removed entry; for r of them a pass over the n + r entries, with log r comparisons for each of the n |
//!
//! A table holds at most [`LIMIT`] entries, removed entries under a pin included. One more is the
//! trap [`Reason::StateLimit`](crate::trap::Reason::StateLimit).
//!
//! An operation takes a key in its lent form, [`Key::Lent`], and copies it when it is new. The
//! `_owned` forms of insertion take the key itself and move it into the table.
//!
//! # Positions
//!
//! An alias of an entry (`const e = m.get(k)`, a loop variable) is a position: the value is the
//! place `m.vals[at]`, the key `m.keys.items()[at]`. Insertion and replacement keep every
//! position valid. A removal moves the entries after the removed one, so a position that is
//! used after a removal needs a pin, and a loop that runs across a removal needs a walk.
//!
//! # Walks
//!
//! `for (const [k, v] of m)` whose body, or a function it calls, can edit `m` is a *walk*: the
//! table holds the position the loop visits next and corrects it at every removal.
//!
//! ```
//! use microts::coll::{Map, Walked};
//! # let mut m: Map<u32, f64, Walked> = Map::new();
//! # for key in 0..9 { m.set(key, f64::from(key)); }
//! let walk = m.keys.open();
//! while let Some(at) = m.keys.step(walk) {
//!     if m.vals[at] < 5.0 {
//!         m.remove(at);
//!     }
//! }
//! m.keys.close(walk);
//! # assert_eq!(m.keys.size(), 4);
//! ```
//!
//! A walk visits the entries added during it, skips those removed before their turn, visits a
//! key again that was removed and added again, and stays finished once it returned `None`: the
//! rules of the iterators of `Map` and `Set`. Walks of one table nest and interleave, and close
//! in any order. Every exit of the loop closes its walk. A walk that is never closed costs the
//! removals of its table one comparison each and is no other defect.
//!
//! The walk and the body need no pin: a worklist that removes its current key and adds another
//! holds as many entries as are present. A loop variable that is used after an edit in the same
//! turn is a name of the entry and takes a pin for the rest of the turn.
//!
//! # Pins
//!
//! A *pin* keeps every entry of a table at its position. While one is held, a removal takes
//! the entry out of the search and the order of iteration at once, and marks it; the key and
//! the value stay in the columns, and a name still reads and writes them. `clear` marks every
//! entry. The release of the last pin drops the marked entries, moves the others down and
//! corrects the open walks, in one pass over the table however many they are.
//!
//! - Pins belong to the table and not to one entry: two names of one entry take two pins, and
//!   the names of several entries end in any order.
//! - The generated code pins before the first edit under a live name and ends the pin where the
//!   last use of the name ends, on every path. A pin that is never released keeps every entry
//!   removed later. A release without a pin is an error of the compiler and traps.
//! - [`Map::unpin_take`] ends a pin and moves the value out of its removed entry: the last use
//!   of a name that returns or stores the object. [`Keys::is_removed`] tells the path on which
//!   the entry was removed from the one on which it was not.
//! - A key removed under a pin and added again is a new entry at the end.
//! - Under a pin the columns contain the removed entries. [`Map::iter`], [`Keys::iter`] and
//!   [`Keys::next`] skip them; a loop over the columns themselves does not. In the other modes
//!   the columns contain present entries only, and `iter` is a loop over two slices.
//!
//! A removal of an entry without a name from a table whose mode is not [`Pinned`] can return
//! the entry ([`Map::take`]). A pinned table does not offer it: a caller may hold a name.
//!
//! # Modes
//!
//! The third parameter of a table is what the program does to it: [`Fixed`], [`Walked`] or
//! [`Pinned`], each with the state of the one before. Code and state of walks and pins exist
//! only in tables that use them. [`Map::copied`] copies a table into one of another mode.
//! `Clone` is the copy in the same mode. A copy has no walk and no pin and contains the present
//! entries only, so a copy made inside a loop over its source is an ordinary table.

mod key;
mod keys;
mod map;
mod mode;
mod set;

pub use key::{Key, NarrowKey, PropertyKey, PropertyName, PropertyNumber, property_name};
pub use keys::{Keys, LIMIT, Slot};
pub use map::Map;
pub use mode::{Fixed, Mode, Pinned, Pinning, Unpinned, Walk, Walked, Walking, Walks};
pub use set::Set;
