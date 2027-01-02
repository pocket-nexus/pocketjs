// The accessor is in a nested literal that a function returns.
import type { i32 } from "@pocketjs/framework/solid/std";

export let level: i32 = 0;

const createPanel = (): { name: string; gauge: { level: i32 } } => ({
  name: "p",
  gauge: {
    set level(value: i32) { // @error MT2001 "set"
      level = value;
    },
  },
});

export function case_setter_in_a_nested_literal(): string {
  return createPanel().name;
}
