// An effect that writes a signal runs the dependents of it in the same frame, in a further round.
import { createEffect, createSignal } from "solid-js";
import { idiv, type i32 } from "@pocketjs/framework/solid/std";

const [celsius, setCelsius] = createSignal<i32>(0);
const [fahrenheit, setFahrenheit] = createSignal<i32>(32);
const [changes, setChanges] = createSignal<i32>(0);

createEffect(() => setFahrenheit(idiv(celsius() * 9, 5) + 32));
createEffect(() => {
  console.log("fahrenheit", fahrenheit());
  setChanges((n) => n + 1);
});
createEffect(() => console.log("changes", changes()));

// The function does not see the result of the effect; the next function does.
export function case_write(): i32 {
  setCelsius(100);
  return fahrenheit();
}
export function case_next_frame(): i32[] {
  return [fahrenheit(), changes()];
}

export function case_written_by_hand(): void {
  setFahrenheit(14);
}
// The effect writes the value the signal holds, and the chain ends there.
export function case_no_change_downstream(): void {
  setCelsius(-10);
}
