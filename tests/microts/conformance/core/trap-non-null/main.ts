// `!` on an absent value. The guest erases it and fails where the value is used, so the cases
// use the value in the same expression.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Item {
  name: string;
  tags: string[];
  next?: Item;
  label?: () => string;
}

const items: Item[] = [{ name: "a", tags: [] }];
const wanted: string = "z";

export function case_present(): string {
  return items[0]!.name;
}

export function case_trap_element(): string {
  const index: i32 = 1;
  return items[index]!.name;
}

export function case_trap_find(): string {
  return items.find((item) => item.name === wanted)!.name;
}

export function case_trap_optional_field(): string {
  return items[0]!.next!.name;
}

export function case_trap_method(): string {
  return items[0]!.tags[0]!.toUpperCase();
}

export function case_trap_call(): string {
  return items[0]!.label!();
}

export function case_trap_write(): void {
  items[0]!.next!.name = "b";
}

// @differs: the guest computes undefined + 1, which is NaN; native trap
export function case_number(): i32 {
  const values: i32[] = [];
  return values[0]! + 1;
}

// @differs: the guest returns undefined; native trap
export function case_returned(): string | undefined {
  const names: string[] = [];
  const first: string = names[0]!;
  return first;
}

interface Size {
  width: i32;
  height: i32;
}

// A remainder has the sign of its left operand, so the position is negative and names no element.
// @differs: the guest spreads undefined, which has no property; native trap
export function case_spread_of_absent_element(): Size {
  const sizes: Size[] = [{ width: 1, height: 2 }];
  const position: i32 = -4;
  return { ...sizes[position % 3]!, width: 5 };
}
