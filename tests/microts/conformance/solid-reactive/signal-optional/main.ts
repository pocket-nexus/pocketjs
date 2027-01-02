// A signal without an initial value is absent, and absent is a value for the comparison.
import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [picked, setPicked] = createSignal<i32>();
const [name, setName] = createSignal<string | undefined>("ada");

createEffect(() => console.log("picked", picked() ?? -1));
createEffect(() => {
  const current = name();
  console.log(current === undefined ? "nobody" : `name ${current.length}`);
});

export function case_absent(): boolean {
  return picked() === undefined;
}

export function case_absent_again(): void {
  setPicked(undefined);
}

// Zero and the empty text are present.
export function case_falsy_values(): void {
  setPicked(0);
  setName("");
}

export function case_cleared(): void {
  setPicked(undefined);
  setName(undefined);
}

// A setter of an optional signal takes no argument, which writes an absent value.
export function case_setter_without_argument(): boolean {
  setPicked(3);
  setPicked();
  return picked() === undefined;
}
