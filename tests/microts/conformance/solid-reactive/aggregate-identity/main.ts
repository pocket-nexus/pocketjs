// An object is compared by identity: a new array with equal elements notifies, the same array
// does not.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Point {
  x: i32;
  y: i32;
}

const [list, setList] = createSignal<i32[]>([1, 2]);
const [point, setPoint] = createSignal<Point>({ x: 1, y: 2 });
const [limit, setLimit] = createSignal<i32>(10);
const small = createMemo(() => list().filter((value) => value < limit()));

createEffect(() => console.log("list", list().join(",")));
createEffect(() => console.log("point", point().x, point().y));
createEffect(() => console.log("small", small().join(",")));

export function case_equal_array(): void {
  setList([1, 2]);
}
export function case_equal_object(): void {
  setPoint({ x: 1, y: 2 });
}
export function case_same_array(): void {
  setList(list());
}
export function case_same_object_from_an_updater(): void {
  setPoint((old) => old);
}
// Each run of the memo makes a new array, so the effect runs when the elements are the same.
export function case_memo_with_an_array(): void {
  setLimit(20);
}
