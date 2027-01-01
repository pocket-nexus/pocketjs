// The function of `on` may write a listed signal without a dependency on what it reads.
import { createEffect, createSignal, on } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [text, setText] = createSignal("");
const [undo, setUndo] = createSignal<string[]>([]);
const [turns, setTurns] = createSignal<i32>(0);

// Undo history: the effect reads and writes `undo`.
createEffect(
  on(text, (_next, previous) => {
    if (previous !== undefined) setUndo([...undo(), previous]);
  }),
);
createEffect(
  on(turns, (value) => {
    console.log("turns", value);
    if (value % 4 !== 0) setTurns(value + 1);
  }),
);

export function case_type(): i32 {
  setText("a");
  return undo().length;
}
export function case_type_more(): string {
  setText("ab");
  return undo().join("|");
}
export function case_history(): string {
  return undo().join("|");
}
export function case_own_source(): void {
  setTurns(2);
}
