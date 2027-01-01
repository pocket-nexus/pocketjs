// A function that creates state gives each call its own signals, memos and effects.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Counter {
  count: Accessor<i32>;
  double: Accessor<i32>;
  add: (amount: i32) => void;
}

function createCounter(name: string, start: i32): Counter {
  const [count, setCount] = createSignal<i32>(start);
  const double = createMemo(() => count() * 2);
  createEffect(() => console.log(name, double()));
  return { count, double, add: (amount) => setCount((value) => value + amount) };
}

const apples = createCounter("apples", 1);
const pears = createCounter("pears", 10);

export function case_one_of_two(): i32[] {
  apples.add(4);
  return [apples.count(), apples.double(), pears.count(), pears.double()];
}

export function case_both(): i32 {
  pears.add(1);
  apples.add(1);
  apples.add(1);
  return apples.count() + pears.count();
}
