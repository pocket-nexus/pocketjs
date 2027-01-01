// A scalar that is destructured from a reactive object is a copy.
import { reactive, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  count: i32;
  nested: { value: i32 };
}

const state = reactive<State>({ count: 1, nested: { value: 1 } });
const { count, nested } = state;
watchEffect(() => console.log("copy", count));
watchEffect(() => console.log("nested", nested.value));

export function case_write_the_field(): i32[] {
  state.count = 2;
  return [count, state.count];
}

// The nested object is the object of the state.
export function case_write_the_nested_field(): i32[] {
  state.nested.value = 5;
  return [nested.value, state.nested.value];
}
