// A field holds an element of an array in another field of the same object.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

interface Unit {
  name: string;
  at: Point;
}

const units = (): Unit[] => [
  { name: "a", at: { x: 1, y: 1 } },
  { name: "b", at: { x: 2, y: 2 } },
];

export function case_written_through_the_array(): string {
  const state: { list: Unit[]; selected?: Unit } = { list: units() };
  state.selected = state.list[1];
  state.list[1]!.name = "renamed"; // @error MT7030
  return state.selected?.name ?? "";
}
