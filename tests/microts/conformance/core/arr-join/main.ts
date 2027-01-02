import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Key = "up" | "down";

export function case_separator(): string[] {
  const values: i32[] = [1, 2, 3];
  return [values.join(), values.join(", "), values.join("")];
}

export function case_short_arrays(): string[] {
  const none: i32[] = [];
  const one: i32[] = [7];
  return [none.join("-"), one.join("-")];
}

export function case_strings(): string {
  const words: string[] = ["a", "", "掌", "😀"];
  return words.join("|");
}

export function case_booleans(): string {
  const flags: boolean[] = [true, false];
  return flags.join(" ");
}

export function case_floats(): string {
  const values: f64[] = [0.5, 2, -1.25];
  return values.join(" ");
}

export function case_enums(): string {
  const keys: Key[] = ["down", "up"];
  return keys.join("+");
}

export function case_absent_elements_are_empty(): string {
  const values: (i32 | undefined)[] = [1, undefined, 3];
  return values.join(",");
}

export function case_after_map(): string {
  const values: i32[] = [1, 2, 3];
  return values.map((value) => `<${value}>`).join("");
}
