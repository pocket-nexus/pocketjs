import { createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

export const [page, setPage] = createSignal<i32>(0);
export function next(): void { setPage(value => value + 1); console.log("page " + page()); }
export function toolbar(): void { console.log("toolbar"); }
export function reset(): void { setPage(0); console.log("reset"); }
