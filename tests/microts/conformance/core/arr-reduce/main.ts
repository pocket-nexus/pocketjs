import type { f64, i32 } from "@pocketjs/framework/solid/std";

const values: i32[] = [3, 1, 4, 1, 5];

interface Line {
  price: f64;
  count: i32;
}

export function case_sum(): i32 {
  return values.reduce((sum, value) => sum + value, 0);
}

export function case_product(): i32 {
  return values.reduce((product, value) => product * value, 1);
}

export function case_maximum(): i32 {
  return values.reduce((best, value) => (value > best ? value : best), -1);
}

export function case_to_string(): string {
  return values.reduce((text, value) => `${text}${value}`, ">");
}

export function case_with_index(): i32 {
  return values.reduce((sum, value, index) => sum + value * index, 0);
}

export function case_of_empty(): i32 {
  const none: i32[] = [];
  return none.reduce((sum, value) => sum + value, 42);
}

export function case_to_other_numeric_type(): f64 {
  const lines: Line[] = [
    { price: 1.25, count: 4 },
    { price: 10, count: 1 },
  ];
  return lines.reduce((total: f64, line) => total + line.price, 0.5);
}

export function case_to_array(): i32[] {
  const start: i32[] = [];
  return values.reduce((unique, value) => (unique.includes(value) ? unique : [...unique, value]), start);
}

export function case_to_object(): { even: i32; odd: i32 } {
  const start: { even: i32; odd: i32 } = { even: 0, odd: 0 };
  return values.reduce(
    (counts, value) => (value % 2 === 0 ? { ...counts, even: counts.even + 1 } : { ...counts, odd: counts.odd + 1 }),
    start,
  );
}

export function case_reduce_right(): string {
  const letters: string[] = ["a", "b", "c"];
  return letters.reduceRight((text, letter) => text + letter, "");
}

export function case_boolean(): boolean {
  return values.reduce((all: boolean, value) => all && value > 0, true);
}
