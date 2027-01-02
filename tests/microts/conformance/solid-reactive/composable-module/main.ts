// State of a module is one instance for every module that imports it.
import { createEffect, createMemo } from "solid-js";
import { add, remove, size, total } from "./cart.ts";
import { summary } from "./summary.ts";

const isEmpty = createMemo(() => size() === 0);
createEffect(() => console.log("empty", isEmpty()));

export function case_add(): string {
  add("tea", 3);
  add("salt", 2);
  return summary();
}
export function case_remove(): string {
  remove("tea");
  return summary();
}
export function case_remove_the_last(): string {
  remove("salt");
  return `${summary()} ${total()}`;
}
