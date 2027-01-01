import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Suit = "hearts" | "spades" | "clubs";

const values: i32[] = [5, 3, 5, 8];

export function case_includes(): boolean[] {
  const none: i32[] = [];
  return [values.includes(3), values.includes(4), none.includes(0)];
}

export function case_index_of(): i32[] {
  return [values.indexOf(5), values.indexOf(8), values.indexOf(1)];
}

export function case_last_index_of(): i32[] {
  return [values.lastIndexOf(5), values.lastIndexOf(3), values.lastIndexOf(1)];
}

export function case_strings(): i32[] {
  const names: string[] = ["ada", "bob", "ada"];
  const wanted = "b" + "ob";
  return [names.indexOf(wanted), names.lastIndexOf("ada"), names.indexOf("ADA")];
}

export function case_booleans(): boolean[] {
  const flags: boolean[] = [false, false];
  return [flags.includes(true), flags.includes(false)];
}

export function case_floats(): i32[] {
  const grid: f64[] = [0.5, -0, 1.5];
  return [grid.indexOf(1.5), grid.indexOf(0), grid.indexOf(2)];
}

export function case_enums(): boolean[] {
  const hand: Suit[] = ["spades", "clubs"];
  return [hand.includes("clubs"), hand.includes("hearts"), hand.indexOf("clubs") === 1];
}

export function case_unique(): i32[] {
  const unique: i32[] = [];
  for (const value of values) if (!unique.includes(value)) unique.push(value);
  return unique;
}

export function case_toggle_membership(): i32[][] {
  const toggle = (selected: readonly i32[], id: i32): i32[] =>
    selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id];
  return [toggle([1, 2], 2), toggle([1, 2], 3)];
}
