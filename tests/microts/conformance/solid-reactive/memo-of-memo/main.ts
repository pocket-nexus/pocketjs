// A chain of memos is brought up to date from its source, each memo once.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [source, setSource] = createSignal<i32>(1);
const [offset, setOffset] = createSignal<i32>(0);
const first = createMemo(() => {
  console.log("first");
  return source() * 10;
});
const second = createMemo(() => {
  console.log("second");
  return first() + offset();
});
const third = createMemo(() => {
  console.log("third");
  return second() + 1;
});
createEffect(() => console.log("effect", third()));

// A read at the end of the chain runs all of it.
export function case_read_the_last(): i32 {
  setSource(2);
  return third();
}

export function case_flush_only(): void {
  setSource(3);
}

// A source in the middle leaves the memo above it alone.
export function case_middle_of_the_chain(): i32 {
  setOffset(5);
  return third();
}

// A read in the middle runs the part above it; the rest waits for the flush.
export function case_read_the_middle(): i32 {
  setSource(4);
  const value = second();
  console.log("end of handler");
  return value;
}
