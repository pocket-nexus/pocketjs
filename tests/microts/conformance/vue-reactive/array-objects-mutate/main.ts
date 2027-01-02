// Objects in a reactive array are changed in place through an index, a loop variable, `find` and
// `forEach`.
import { computed, ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Todo {
  id: i32;
  text: string;
  done: boolean;
}

const todos = ref<Todo[]>([
  { id: 1, text: "write", done: false },
  { id: 2, text: "test", done: false },
  { id: 3, text: "ship", done: false },
]);
const open = computed(() => todos.value.filter((todo) => !todo.done));
watchEffect(() => console.log("open", open.value.map((todo) => todo.text).join()));

export function case_index(): i32 {
  todos.value[0]!.done = true;
  return open.value.length;
}

export function case_find(): i32 {
  const todo = todos.value.find((candidate) => candidate.id === 2);
  if (todo) todo.done = !todo.done;
  return open.value.length;
}

export function case_for_of(): void {
  for (const todo of todos.value) todo.done = !todo.done;
}

export function case_for_each(): void {
  todos.value.forEach((todo) => {
    todo.done = false;
  });
}

// The elements of the filtered array are the elements of the source.
export function case_element_of_the_computed_array(): string {
  open.value[1]!.text = "TEST";
  return todos.value[1]!.text;
}

export function case_remove_by_index(): i32 {
  const index = todos.value.findIndex((todo) => todo.id === 1);
  if (index >= 0) todos.value.splice(index, 1);
  return todos.value.length;
}
