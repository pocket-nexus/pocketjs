// `reactive` makes an object whose fields are read and written without `.value`.
import { reactive, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface State {
  count: i32;
  user: { name: string };
  items: string[];
}

const state = reactive<State>({ count: 0, user: { name: "ada" }, items: [] });
watchEffect(() => console.log("count", state.count));
watchEffect(() => console.log("name", state.user.name));
watchEffect(() => console.log("items", state.items.join()));

export function case_field(): i32 {
  state.count++;
  state.count += 2;
  return state.count;
}

export function case_same_value(): void {
  state.count = 3;
}

export function case_nested(): void {
  state.user.name = "grace";
}

export function case_replace_a_part(): void {
  state.user = { name: "alan" };
}

export function case_array(): void {
  state.items.push("a");
  state.items.push("b");
}

export function case_several_fields(): string {
  state.count = 9;
  state.items = ["z"];
  return `${state.count} ${state.items.length} ${state.user.name}`;
}
