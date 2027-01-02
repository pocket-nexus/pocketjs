// The elements of a filtered array are the elements of the source. A write to a field the filter did
// not read computes nothing, and readers of the filtered array see it.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Todo {
  label: string;
  done: boolean;
}
const todos = ref<Todo[]>([
  { label: "write", done: false },
  { label: "test", done: true },
  { label: "ship", done: false },
]);
export let computations: i32 = 0;
export const probes = ["computations"];
const open = computed(() => {
  computations += 1;
  return todos.value.filter((todo) => !todo.done);
});
watchEffect(() => console.log("open", open.value.map((todo) => todo.label).join()));

export function case_unread_by_the_filter(): string {
  todos.value[2]!.label = "SHIP";
  return open.value[1]!.label;
}

// The label of an element that was filtered out has no reader.
export function case_filtered_out(): void {
  todos.value[1]!.label = "TEST";
}

export function case_read_by_the_filter(): string {
  todos.value[1]!.done = false;
  return open.value[1]!.label;
}
