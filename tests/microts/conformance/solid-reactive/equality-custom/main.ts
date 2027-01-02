// A comparator receives the held and the new value. When it returns true the held value stays.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const [level, setLevel] = createSignal<f64>(0, {
  equals: (held, next) => {
    console.log("compare", held, next);
    return Math.abs(next - held) < 1;
  },
});
const [angle, setAngle] = createSignal<i32>(10);
const sector = createMemo(() => angle(), undefined, { equals: (a, b) => a % 90 === b % 90 });

createEffect(() => console.log("level", level()));
createEffect(() => console.log("sector", sector()));

export function case_kept(): f64 {
  setLevel(0.5);
  return level();
}

// The second write is compared with the value held, not with the value that was refused.
export function case_small_steps(): f64 {
  setLevel(0.9);
  setLevel(1.25);
  setLevel(1.5);
  return level();
}

// The comparator decides alone: it runs when both values are the same.
export function case_identical(): void {
  setLevel(1.25);
}

// The value of a memo stays too.
export function case_memo_kept(): i32 {
  setAngle(100);
  return sector();
}

export function case_memo_changed(): i32 {
  setAngle(101);
  return sector();
}
