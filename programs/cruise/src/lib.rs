//! A trip is a timeline sampled by distance. Hosts provide a clock, city
//! packs, PocketJS and a renderer. No host, file, or GU handles live here.
#![no_std]
extern crate alloc;

mod city;
mod overlay;
mod session;
mod world;
pub use city::*;
pub use overlay::*;
pub use session::*;
pub use world::*;
