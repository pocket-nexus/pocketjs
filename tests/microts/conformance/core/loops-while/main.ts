import { idiv, type f64, type i32 } from "@pocketjs/framework/solid/std";

export function case_while(): i32 {
  let n: i32 = 1;
  while (n < 100) n *= 2;
  return n;
}

export function case_while_never_runs(): i32 {
  let count: i32 = 0;
  while (count > 0) count++;
  return count;
}

export function case_do_while_runs_once(): i32 {
  let count: i32 = 10;
  do {
    count++;
  } while (count < 5);
  return count;
}

export function case_do_while_continue(): i32[] {
  const odd: i32[] = [];
  let i: i32 = 0;
  do {
    i++;
    if (i % 2 === 0) continue;
    odd.push(i);
  } while (i < 7);
  return odd;
}

export function case_break(): i32 {
  let i: i32 = 0;
  while (true) {
    if (i * i > 50) break;
    i++;
  }
  return i;
}

export function case_continue(): i32 {
  let i: i32 = 0;
  let sum: i32 = 0;
  while (i < 10) {
    i++;
    if (i % 3 !== 0) continue;
    sum += i;
  }
  return sum;
}

export function case_return_from_loop(): i32 {
  let n: i32 = 1000;
  while (true) {
    if (n % 7 === 0) return n;
    n++;
  }
}

export function case_two_variables(): i32[] {
  let low: i32 = 0;
  let high: i32 = 9;
  while (low < high) {
    low += 2;
    high -= 1;
  }
  return [low, high];
}

export function case_condition_with_call(): string {
  const queue: string[] = ["a", "b", "c"];
  let out = "";
  while (queue.length > 0) out += queue.shift() ?? "";
  return out;
}

export function case_assignment_in_condition(): i32[] {
  const source: i32[] = [4, 5, 6];
  const seen: i32[] = [];
  let next: i32 | undefined;
  while ((next = source.pop()) !== undefined) seen.push(next);
  return seen;
}

export function case_halving(): string {
  let n: i32 = 20;
  let text = "";
  while (n > 0) {
    text = `${n % 2}${text}`;
    n = idiv(n, 2);
  }
  return text;
}

export function case_float_counter(): f64 {
  let x: f64 = 1;
  while (x > 0.1) x /= 2;
  return x;
}
