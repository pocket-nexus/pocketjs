import { createEffect, createSignal } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [value, setValue] = createSignal<i32>(1);
console.log("level");
createEffect(() => console.log("level effect", value()));
console.log("level end");

export const level = value;
export function raise(): void {
  setValue((current) => current + 1);
}
