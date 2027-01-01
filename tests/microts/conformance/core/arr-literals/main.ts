import type { f64, i32, u8 } from "@pocketjs/framework/solid/std";

const shared: i32[] = [1, 2, 3];

export function case_literals(): i32[][] {
  return [[], [5], [1, 2, 3]];
}

export function case_element_types(): string {
  const bytes: u8[] = [0, 255];
  const floats: f64[] = [1, 0.5];
  const flags: boolean[] = [true, false];
  const names: string[] = ["a", "b"];
  return `${bytes.length + floats.length + flags.length + names.length} ${floats[1]} ${flags[1]} ${names[0]}`;
}

export function case_computed_elements(): i32[] {
  const n: i32 = 4;
  return [n, n + 1, n * n, -n];
}

export function case_spread(): i32[] {
  return [...shared];
}

export function case_spread_in_the_middle(): i32[] {
  return [0, ...shared, 4, ...shared];
}

export function case_spread_empty(): i32[] {
  const none: i32[] = [];
  return [...none, 1, ...none];
}

export function case_spread_is_a_copy(): i32[][] {
  const original: i32[] = [1, 2];
  const extended: i32[] = [...original];
  extended.push(3);
  original[0] = 9;
  return [original, extended];
}

export function case_spread_of_result(): string[] {
  const letters = (): string[] => ["x", "y"];
  return ["w", ...letters(), "z"];
}

export function case_conditional_spread(): i32[] {
  const extra = true;
  const more = false;
  const none: i32[] = [];
  return [1, ...(extra ? [2, 3] : none), ...(more ? [4] : none)];
}

export function case_module_constant_unchanged(): i32[] {
  return shared;
}
