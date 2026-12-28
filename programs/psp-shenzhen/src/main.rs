#![cfg_attr(target_os = "psp", no_std, no_main)]

extern crate alloc;
mod assets;
mod map;
mod road;
mod scene;

#[cfg(target_os = "psp")]
mod ge;
#[cfg(target_os = "psp")]
mod host;
#[cfg(all(feature = "verify", target_os = "psp"))]
mod verify;
#[cfg(target_os = "psp")]
pocketjs_psp::module!("CityCruise", host::run, graphics = Some(host::graphics));

#[cfg(not(target_os = "psp"))]
#[path = "../tests/sink.rs"]
mod ge;
#[cfg(not(target_os = "psp"))]
fn main() {
    ge::run();
}
