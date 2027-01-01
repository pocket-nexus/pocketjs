import type { i32 } from "@pocketjs/framework/solid/std";

const digits: i32[] = [1, 2, 3];

export function case_order(): i32 {
  return digits.reduceRight((value, digit) => value * 10 + digit, 0);
}

export function case_index(): string {
  return digits.reduceRight((text, digit, index) => `${text}[${index}]${digit}`, "");
}

export function case_to_array(): i32[] {
  const start: i32[] = [];
  return digits.reduceRight((out, digit) => [...out, digit], start);
}

export function case_to_object(): { last: i32; count: i32 } {
  const start: { last: i32; count: i32 } = { last: 0, count: 0 };
  return digits.reduceRight((state, digit) => ({ last: digit, count: state.count + 1 }), start);
}

export function case_of_empty(): i32 {
  const none: i32[] = [];
  return none.reduceRight((sum, value) => sum + value, 7);
}

export function case_compose(): i32 {
  const steps: ((n: i32) => i32)[] = [(n) => n + 1, (n) => n * 10];
  return steps.reduceRight((value, step) => step(value), 3);
}
