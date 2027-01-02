// Effects run in the order in which the writes of the frame reached them.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(0);
const [b, setB] = createSignal<i32>(0);
const [c, setC] = createSignal<i32>(0);
createEffect(() => console.log("a", a()));
createEffect(() => console.log("b", b()));
createEffect(() => console.log("c", c()));

export function case_in_order_of_creation(): void {
  setA(1);
  setB(1);
  setC(1);
}

export function case_in_order_of_writes(): void {
  setC(2);
  setA(2);
  setB(2);
}

// The first write decides the place.
export function case_written_twice(): void {
  setB(3);
  setA(3);
  setB(4);
}
