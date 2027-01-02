// An effect over all elements depends on the fields it read of each element.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Todo {
  label: string;
  done: boolean;
  order: i32;
}

const todos = ref<Todo[]>([
  { label: "write", done: false, order: 0 },
  { label: "test", done: false, order: 1 },
]);
watchEffect(() => console.log("labels", todos.value.map((todo) => todo.label).join()));
watchEffect(() => console.log("open", todos.value.filter((todo) => !todo.done).length));
watchEffect(() => {
  let first = "none";
  for (const todo of todos.value) {
    if (todo.done) {
      first = todo.label;
      break;
    }
  }
  console.log("first done", first);
});

export function case_write_done(): void {
  todos.value[1]!.done = true;
}

export function case_write_label(): void {
  todos.value[0]!.label = "draft";
}

export function case_write_unread_field(): void {
  for (const todo of todos.value) todo.order += 1;
}

export function case_append(): void {
  todos.value.push({ label: "ship", done: false, order: 9 });
}
