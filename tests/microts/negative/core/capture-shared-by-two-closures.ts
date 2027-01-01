// Two closures of one object use the variable, and one of them assigns it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Counter {
  increment: () => void;
  read: () => i32;
}

function createCounter(): Counter {
  let count: i32 = 0;
  return {
    increment: () => {
      count += 1; // @error MT7010
    },
    read: () => count,
  };
}

export function case_writer_and_reader(): i32 {
  const counter = createCounter();
  counter.increment();
  counter.increment();
  return counter.read();
}
