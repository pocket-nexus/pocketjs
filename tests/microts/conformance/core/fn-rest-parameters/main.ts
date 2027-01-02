import type { i32 } from "@pocketjs/framework/solid/std";

function sum(...values: i32[]): i32 {
  let total: i32 = 0;
  for (const value of values) total += value;
  return total;
}

export function case_argument_counts(): i32[] {
  return [sum(), sum(5), sum(1, 2, 3)];
}

export function case_after_fixed_parameters(): string {
  const format = (head: string, ...tail: string[]): string => `${head}(${tail.join(", ")})`;
  return `${format("f")} ${format("g", "x", "y")}`;
}

export function case_spread_argument(): i32 {
  const values: i32[] = [4, 5, 6];
  return sum(...values);
}

export function case_spread_and_items(): i32 {
  const values: i32[] = [10, 20];
  return sum(1, ...values, 2);
}
