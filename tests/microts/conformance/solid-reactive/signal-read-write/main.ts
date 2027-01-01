// A write is visible to the next read of the same function; effects are not needed for it.
import { createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);
const [name, setName] = createSignal("start");
const [open, setOpen] = createSignal(false);

export function case_initial_value(): string {
  return `${count()} ${name()} ${open()}`;
}

export function case_read_after_write(): i32[] {
  const before = count();
  setCount(5);
  return [before, count()];
}

// The state of one function is the start of the next.
export function case_state_stays(): i32 {
  return count();
}

// Each updater receives the value the previous write left.
export function case_updater_sees_the_last_write(): i32 {
  setCount((value) => value + 1);
  setCount((value) => value * 10);
  return count();
}

export function case_text_and_boolean(): string {
  setName((text) => text + "!");
  setOpen((value) => !value);
  return `${name()} ${open()}`;
}

// A read in the argument of a setter is evaluated before the write.
export function case_argument_reads_the_old_value(): i32 {
  setCount(count() + count());
  return count();
}
