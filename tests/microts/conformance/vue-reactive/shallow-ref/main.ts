// A `shallowRef` notifies when its value is replaced. A write inside the object notifies nobody.
import { shallowRef, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  count: i32;
  items: i32[];
}

const state = shallowRef<State>({ count: 0, items: [] });
watchEffect(() => console.log("state", state.value.count, state.value.items.length));

export function case_write_inside(): i32 {
  state.value.count = 1;
  state.value.items.push(1);
  return state.value.count;
}

export function case_same_object(): void {
  state.value = state.value;
}

// The earlier writes are visible now.
export function case_replace(): void {
  state.value = { ...state.value };
}
