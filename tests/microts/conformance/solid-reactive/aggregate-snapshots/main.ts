// Arrays that were in the signal stay what they were: a history keeps them and puts them back.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [cells, setCells] = createSignal<i32[]>([0, 0]);
const [past, setPast] = createSignal<i32[][]>([]);
const canUndo = createMemo(() => past().length > 0);
let lastSeen: i32[] = [];

createEffect(() => {
  console.log("cells", lastSeen.join("") || "none", "to", cells().join(""));
  lastSeen = cells();
});
createEffect(() => console.log("undo", canUndo()));

const put = (at: i32, value: i32): void => {
  setPast([...past(), cells()]);
  setCells(cells().map((cell, index) => (index === at ? value : cell)));
};
const undo = (): void => {
  const last = past()[past().length - 1];
  if (last === undefined) return;
  setCells(last);
  setPast(past().slice(0, -1));
};

export function case_put(): i32[] {
  put(0, 7);
  return cells();
}
export function case_put_twice(): i32[][] {
  put(1, 8);
  put(0, 9);
  return past();
}
export function case_undo(): i32[] {
  undo();
  return cells();
}
export function case_undo_all(): i32[] {
  undo();
  undo();
  undo();
  return cells();
}
