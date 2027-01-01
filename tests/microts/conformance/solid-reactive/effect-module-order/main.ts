// An effect of an imported module has run before the modules that import it are evaluated.
import { createEffect } from "solid-js";
import { level, raise } from "./level.ts";

console.log("main");
createEffect(() => console.log("main effect", level()));
raise();
console.log("main end");

export function case_raise(): void {
  raise();
}
