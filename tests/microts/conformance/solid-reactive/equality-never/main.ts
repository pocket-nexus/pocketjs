// With `equals: false` every write notifies.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [pulse, setPulse] = createSignal<i32>(0, { equals: false });
const [input, setInput] = createSignal<i32>(3);
const sign = createMemo(() => input() > 0, undefined, { equals: false });
const quietSign = createMemo(() => input() > 0);

createEffect(() => console.log("pulse", pulse()));
createEffect(() => console.log("sign", sign()));
createEffect(() => console.log("quiet", quietSign()));

export function case_same_value(): void {
  setPulse(0);
}

// Two writes of one frame are one run.
export function case_twice(): void {
  setPulse(0);
  setPulse(0);
}

// A memo with `equals: false` notifies each time it runs.
export function case_memo_runs_again(): void {
  setInput(4);
}

// The memo does not run when its source did not change.
export function case_memo_source_unchanged(): void {
  setInput(4);
}
