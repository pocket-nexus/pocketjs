// The callback of a memo receives the value of its last run, and an initial value at the first run.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [amount, setAmount] = createSignal<i32>(5);
const [score, setScore] = createSignal<i32>(3);

const total = createMemo<i32>((sum) => sum + amount(), 100);
const best = createMemo<i32>((previous) => Math.max(previous ?? 0, score()));
const history = createMemo<i32[]>((seen) => [...seen, score()], []);

createEffect(() => console.log("total", total(), "best", best()));
createEffect(() => console.log("history", history().join(",")));

export function case_first_run(): i32[] {
  return [total(), best()];
}

export function case_accumulates(): i32 {
  setAmount(7);
  return total();
}

// One run for two writes: the memo does not see the first.
export function case_skips_a_write(): i32 {
  setAmount(1);
  setAmount(2);
  return total();
}

export function case_lower_score(): i32 {
  setScore(1);
  return best();
}

export function case_higher_score(): i32[] {
  setScore(9);
  return history();
}
