// A function that returns a function of its own type.
import type { i32 } from "@pocketjs/framework/solid/std";

type Step = () => Step;

export function case_steps(): i32 {
  const start: Step = () => start; // @error MT1035
  start()();
  return 1;
}
