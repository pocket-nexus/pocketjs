import type { i32 } from "@pocketjs/framework/solid/std";

const a: i32 = 17;
const b: i32 = -5;

export function case_add_sub(): i32[] {
  return [a + b, a - b, b - a, b + b];
}

export function case_multiply(): i32[] {
  return [a * b, b * b, a * 0, -1 * a];
}

export function case_negate(): i32[] {
  return [-a, -b, -(a + b), +a];
}

export function case_precedence(): i32[] {
  return [a + b * 2, (a + b) * 2, a - b - 1, a - (b - 1), -a * -b + 3];
}

export function case_compound_assignment(): i32[] {
  let x: i32 = 10;
  const seen: i32[] = [];
  x += 5;
  seen.push(x);
  x -= 20;
  seen.push(x);
  x *= -3;
  seen.push(x);
  x %= 4;
  seen.push(x);
  return seen;
}

export function case_increment_statements(): i32 {
  let n: i32 = 3;
  n++;
  ++n;
  n--;
  n++;
  --n;
  return n;
}

export function case_inferred_local(): i32 {
  const base = a * 2;
  let sum = base;
  sum += b;
  return sum;
}

export function case_literal_notations(): i32[] {
  return [0x1f, 0b1010, 0o17, 1_000_000, 0xff - 0xf0];
}

export function case_limits(): i32[] {
  const highest: i32 = 2147483647;
  const lowest: i32 = -2147483648;
  return [highest, lowest, highest + lowest, lowest + 1, highest - 1];
}
