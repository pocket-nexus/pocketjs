// A table of reactive rows: each element of the literal is a call of a composable.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { Accessor, Setter } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

interface Row {
  label: string;
  value: Accessor<i32>;
  setValue: Setter<i32>;
}
function createRow(label: string, start: i32): Row {
  const [value, setValue] = createSignal<i32>(start);
  return { label, value, setValue };
}

const rows: Row[] = [createRow("red", 1), createRow("green", 2), createRow("blue", 3)];
const [index, setIndex] = createSignal<i32>(0);
const sum = createMemo<i32>(() => rows.reduce((total: i32, row) => total + row.value(), 0));
createEffect(() => console.log("sum", sum()));
createEffect(() => console.log("selected", rows[index()]!.label, rows[index()]!.value()));

export function case_row_not_selected(): void {
  rows[1]!.setValue(20);
}
export function case_select(): void {
  setIndex(1);
}
export function case_selected_row(): void {
  rows[index()]!.setValue((value) => value + 1);
}
export function case_row_no_longer_selected(): void {
  rows[0]!.setValue(5);
}
export function case_all(): i32 {
  for (const row of rows) row.setValue(0);
  return sum();
}
