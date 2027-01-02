// An object moves from one reactive array to another. Effects of both arrays run, and a later write
// through the new place runs its readers.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Card {
  title: string;
  moves: i32;
}

const todo = ref<Card[]>([
  { title: "a", moves: 0 },
  { title: "b", moves: 0 },
]);
const done = ref<Card[]>([]);
const text = (cards: Card[]): string => cards.map((card) => `${card.title}${card.moves}`).join();
watchEffect(() => console.log("todo", text(todo.value)));
watchEffect(() => console.log("done", text(done.value)));

export function case_move(): void {
  const card = todo.value.shift();
  if (card) done.value.push(card);
}

export function case_write_at_the_new_place(): void {
  done.value[0]!.moves += 1;
}

export function case_move_with_splice(): void {
  done.value.push(...todo.value.splice(0, 1));
}

export function case_swap(): void {
  const first = done.value[0]!;
  done.value[0] = done.value[1]!;
  done.value[1] = first;
}
