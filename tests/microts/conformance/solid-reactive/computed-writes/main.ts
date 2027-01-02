// createComputed runs at creation and, at the flush, before every effect. It keeps one signal in
// step with another.
import { createComputed, createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [value, setValue] = createSignal<i32>(3);
const [draft, setDraft] = createSignal<i32>(0);
createEffect(() => console.log("effect", value(), draft()));
createComputed(() => {
  console.log("computed", value());
  setDraft(value());
});
console.log("draft", draft());

export function case_edit_the_draft(): i32 {
  setDraft(50);
  return draft();
}
// The computation runs at the flush, so the function reads the draft as it was.
export function case_new_value(): i32 {
  setValue(4);
  return draft();
}
export function case_after(): i32 {
  return draft();
}
