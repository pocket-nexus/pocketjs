// A list of objects: one element is replaced, and the others keep their identity.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Todo {
  id: i32;
  title: string;
  done: boolean;
}

const [todos, setTodos] = createSignal<Todo[]>([
  { id: 1, title: "one", done: false },
  { id: 2, title: "two", done: true },
]);
const [nextId, setNextId] = createSignal<i32>(3);
const left = createMemo<i32>(() => todos().filter((todo) => !todo.done).length);
const first = createMemo(() => todos()[0]);

createEffect(() => console.log("left", left()));
createEffect(() => console.log("first", first()?.title ?? "none"));

const toggle = (id: i32): void => {
  setTodos((list) => list.map((todo) => (todo.id === id ? { ...todo, done: !todo.done } : todo)));
};

export function case_add(): i32 {
  setTodos([...todos(), { id: nextId(), title: "three", done: false }]);
  setNextId((id) => id + 1);
  return todos().length;
}
// The first element is the same object, so the memo `first` has the same value.
export function case_toggle_another(): Todo[] {
  toggle(2);
  return todos();
}
export function case_toggle_the_first(): void {
  toggle(1);
}
export function case_remove_the_first(): void {
  setTodos((list) => list.filter((todo) => todo.id !== 1));
}
export function case_clear_done(): Todo[] {
  toggle(2);
  setTodos(todos().filter((todo) => !todo.done));
  return todos();
}
