// The callback of an effect or a memo may be a function declared elsewhere.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [count, setCount] = createSignal<i32>(1);

function square(): i32 {
  return count() * count();
}
function report(): void {
  console.log("square", squared());
}

const squared = createMemo(square);
createEffect(report);

// Called outside a reaction, the function reads the state and depends on nothing.
export function case_called_directly(): i32 {
  setCount(4);
  report();
  return square();
}
