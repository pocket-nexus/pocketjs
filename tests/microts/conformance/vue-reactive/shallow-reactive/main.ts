// A `shallowReactive` object tracks its own fields and nothing below them.
import { shallowReactive, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  count: i32;
  nested: { value: i32 };
}

const state = shallowReactive<State>({ count: 0, nested: { value: 0 } });
watchEffect(() => console.log("state", state.count, state.nested.value));

export function case_field(): void {
  state.count = 1;
}

export function case_below(): i32 {
  state.nested.value = 1;
  return state.nested.value;
}

export function case_replace_below(): void {
  state.nested = { value: 2 };
}
