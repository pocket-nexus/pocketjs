// `xs[i]` outside the array is `undefined`.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  name: string;
  tags: string[];
  price?: i32;
}

const items: Item[] = [
  { name: "a", tags: ["x", "y"], price: 3 },
  { name: "b", tags: [] },
];

export function case_default(): string[] {
  const words: string[] = ["zero", "one"];
  const out: string[] = [];
  for (let i: i32 = -1; i < 4; i++) out.push(words[i] ?? `no ${i}`);
  return out;
}

export function case_compare_with_undefined(): i32[] {
  const values: i32[] = [5, 0];
  const lookup = (index: i32): i32 => {
    const value = values[index];
    if (value === undefined) return -1;
    return value + 1;
  };
  return [lookup(0), lookup(1), lookup(2), lookup(-1)];
}

export function case_presence_without_a_local(): boolean[] {
  const values: i32[] = [0];
  const next: i32 = 1;
  return [values[0] !== undefined, values[next] !== undefined];
}

export function case_optional_field(): (string | undefined)[] {
  return [items[0]?.name, items[1]?.name, items[2]?.name];
}

export function case_optional_field_of_optional(): i32[] {
  return [items[0]?.price ?? -1, items[1]?.price ?? -1, items[2]?.price ?? -1];
}

export function case_optional_element_of_element(): (string | undefined)[] {
  const row: i32 = 5;
  return [items[0]?.tags[1], items[1]?.tags[0], items[row]?.tags[0]];
}

export function case_truthiness(): string[] {
  const words: string[] = ["a", ""];
  const show = (index: i32): string => {
    const word = words[index];
    if (word) return word;
    return "blank";
  };
  return [show(0), show(1), show(2)];
}

export function case_object_or_absent(): string {
  const last = items[items.length];
  if (last) return last.name;
  return "none";
}

export function case_loop_until_absent(): i32 {
  const values: i32[] = [4, 5, 6];
  let sum: i32 = 0;
  let i: i32 = 0;
  let value = values[i];
  while (value !== undefined) {
    sum += value;
    i++;
    value = values[i];
  }
  return sum * 10 + i;
}

export function case_empty_array(): (i32 | undefined)[] {
  const none: i32[] = [];
  return [none[0], none[none.length - 1]];
}

export function case_absent_in_the_middle_of_a_path(): i32 {
  const grid: i32[][] = [[1, 2], [3]];
  const at = (x: i32, y: i32): i32 => grid[y]?.[x] ?? 0;
  return at(0, 0) * 1000 + at(1, 1) * 100 + at(0, 2) * 10 + at(1, 0);
}
