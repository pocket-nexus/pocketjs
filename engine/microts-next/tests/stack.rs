//! The limit of the stack. The floor belongs to the process, so this file has one test.

use std::panic::catch_unwind;

use microts::stack;

const STACK: usize = 256 * 1024;
const ROOM: usize = 64 * 1024;

/// Recurses until `depth`, and gives the sum of the numbers on the way.
fn sum(depth: u32) -> u32 {
    stack::check();
    if depth == 0 {
        0
    } else {
        std::hint::black_box(depth).wrapping_add(sum(depth - 1))
    }
}

#[test]
fn a_recursion_stops_at_the_floor() {
    // Without a floor nothing stops.
    assert_eq!(sum(10), 55);
    let run = || {
        stack::set_floor(stack::here() - (STACK - ROOM));
        assert_eq!(sum(10), 55);
        let stopped = catch_unwind(|| sum(u32::MAX)).expect_err("the recursion has no end");
        let text = stopped.downcast_ref::<String>().cloned().or_else(|| {
            stopped
                .downcast_ref::<&str>()
                .map(|text| (*text).to_owned())
        });
        assert_eq!(text.as_deref(), Some("recursion limit"));
        // The stack is free again after the stop.
        assert_eq!(sum(10), 55);
    };
    std::thread::Builder::new()
        .stack_size(STACK)
        .spawn(run)
        .expect("a thread")
        .join()
        .expect("the work ends");
}
