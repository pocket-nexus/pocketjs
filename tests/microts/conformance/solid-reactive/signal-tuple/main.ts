// createSignal returns a tuple: it can be kept whole, or taken apart in part.
import { createEffect, createSignal } from "solid-js";
import type { Accessor, Setter, Signal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const whole: Signal<i32> = createSignal<i32>(1);
const [ticks] = createSignal<i32>(40);
const [, setHidden] = createSignal<i32>(0);
const [value, setValue] = createSignal<i32>(7);

createEffect(() => console.log("whole", whole[0]()));

const read: Accessor<i32> = value;
const write: Setter<i32> = setValue;

export function case_by_index(): i32 {
  whole[1](2);
  return whole[0]();
}

export function case_accessor_only(): i32 {
  return ticks();
}

export function case_setter_only(): i32 {
  return setHidden((n) => n + 1) + setHidden((n) => n + 1);
}

// Another name of an accessor or a setter is the same signal.
export function case_second_names(): i32 {
  write(9);
  return read() + value();
}
