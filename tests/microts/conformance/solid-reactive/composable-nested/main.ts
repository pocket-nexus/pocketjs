// A composable calls another one and connects to it through accessors.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";
import { idiv, type i32 } from "@pocketjs/framework/solid/std";

// The value before the last change of the source.
function createPrevious(source: Accessor<i32>): Accessor<i32 | undefined> {
  const [previous, setPrevious] = createSignal<i32 | undefined>(undefined);
  createEffect(
    on(source, (_value, last) => {
      setPrevious(last);
    }),
  );
  return previous;
}

interface Pager {
  page: Accessor<i32>;
  cameFrom: Accessor<i32 | undefined>;
  show: (row: i32) => void;
}
function createPager(rows: Accessor<i32>, size: i32): Pager {
  const [row, setRow] = createSignal<i32>(0);
  const page = createMemo(() => idiv(Math.min(row(), rows() - 1), size));
  createEffect(() => {
    const shown = page();
    console.log("show page", shown);
    onCleanup(() => console.log("leave page", shown));
  });
  return { page, cameFrom: createPrevious(page), show: setRow };
}

const [rows, setRows] = createSignal<i32>(50);
const pager = createPager(rows, 10);

export function case_same_page(): i32 {
  pager.show(7);
  return pager.page();
}
export function case_other_page(): i32 {
  pager.show(42);
  return pager.page();
}
export function case_came_from(): i32 {
  return pager.cameFrom() ?? -1;
}
export function case_fewer_rows(): i32 {
  setRows(15);
  return pager.page();
}
export function case_came_from_after(): i32 {
  return pager.cameFrom() ?? -1;
}
