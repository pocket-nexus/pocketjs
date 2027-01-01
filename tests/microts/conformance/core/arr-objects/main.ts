import type { i32 } from "@pocketjs/framework/solid/std";

interface Todo {
  id: i32;
  text: string;
  done: boolean;
}

export let todos: Todo[] = [];
export const probes = ["todos"];

let nextId: i32 = 1;

function add(text: string): void {
  todos.push({ id: nextId, text, done: false });
  nextId += 1;
}

export function case_add(): i32 {
  add("write");
  add("test");
  add("ship");
  return todos.length;
}

export function case_toggle_by_replacement(): void {
  todos = todos.map((todo) => (todo.id === 2 ? { ...todo, done: !todo.done } : todo));
}

export function case_write_field_of_element(): void {
  todos[0]!.text = "rewrite";
  todos[2]!.done = true;
}

export function case_count_done(): i32 {
  return todos.filter((todo) => todo.done).length;
}

export function case_names(): string {
  return todos.map((todo) => (todo.done ? `[x] ${todo.text}` : `[ ] ${todo.text}`)).join("; ");
}

export function case_remove_by_id(): i32 {
  todos = todos.filter((todo) => todo.id !== 2);
  return todos.length;
}

export function case_replace_element(): void {
  todos[0] = { id: 10, text: "fresh", done: false };
}

export function case_element_fields(): string {
  const last = todos[todos.length - 1]!;
  return `${last.id} ${last.text} ${last.done}`;
}

export function case_all_done(): boolean[] {
  const before = todos.every((todo) => todo.done);
  for (let i: i32 = 0; i < todos.length; i++) todos[i]!.done = true;
  return [before, todos.every((todo) => todo.done)];
}
