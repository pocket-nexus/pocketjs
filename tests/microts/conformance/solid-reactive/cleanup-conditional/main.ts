// A cleanup belongs to the run that registered it: a run that registers none leaves none.
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [active, setActive] = createSignal(true);
const [n, setN] = createSignal<i32>(1);
let open: i32 = 0;

const acquire = (name: string): void => {
  open += 1;
  console.log("acquire", name);
  onCleanup(() => {
    open -= 1;
    console.log("release", name);
  });
};

createEffect(() => {
  if (!active()) {
    console.log("inactive");
    return;
  }
  for (let i: i32 = 0; i < n(); i++) acquire(`r${i}`);
});

export function case_more(): i32 {
  setN(3);
  return open;
}
export function case_inactive(): i32 {
  setActive(false);
  return open;
}
export function case_active_again(): i32 {
  setActive(true);
  setN(1);
  return open;
}
export function case_open(): i32 {
  return open;
}
