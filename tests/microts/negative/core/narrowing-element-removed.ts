// A narrowed element is another one, or none, after elements were removed or moved.
import type { i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 };

const shapes = (): Shape[] => [
  { kind: "circle", r: 1 },
  { kind: "square", side: 2 },
];

export function case_splice(): i32 {
  const list = shapes();
  if (list[0]?.kind !== "circle") return 0;
  list.splice(0, 1);
  return list[0].r; // @error MT7033
}

export function case_reverse(): i32 {
  const list = shapes();
  if (list[0]?.kind !== "circle") return 0;
  list.reverse();
  return list[0].r; // @error MT7033
}

const drop = (list: Shape[]): void => {
  list.shift();
};

export function case_removed_by_a_call(): i32 {
  const list = shapes();
  if (list[0]?.kind !== "circle") return 0;
  drop(list);
  return list[0].r; // @error MT7033
}
