// Functions inside tuples, records, options and arrays, and functions that take and give functions.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

type Op = (a: i32, b: i32) => i32;

interface Button { label: string; press: (() => void) | null; weigh?: (n: f64) => f64 }

export function case_record_by_key(): i32[] {
  type K = "add" | "sub";
  const ops: Record<K, Op> = { add: (a, b) => a + b, sub: (a, b) => a - b };
  const run = (k: K): i32 => ops[k](7, 3);
  return [run("add"), run("sub")];
}

export function case_array_of_functions(): i32 {
  const ops: Op[] = [(a, b) => a * b, (a, b) => Math.max(a, b), (a, b) => a - b];
  let r: i32 = 1;
  for (const op of ops) r = op(r, 4);
  return r;
}

export function case_nullable_field(): string {
  const say = (b: Button): string => (b.press === null ? "no" : "yes");
  const b: Button = { label: "x", press: null };
  b.press?.();
  const before = say(b);
  b.press = () => {};
  b.press();
  b.press?.();
  return before + say(b);
}

export function case_optional_field(): f64[] {
  const a: Button = { label: "a", press: null };
  const b: Button = { label: "b", press: null, weigh: (n) => n * 2 };
  return [a.weigh?.(3) ?? -1, b.weigh?.(3) ?? -1];
}

export function case_returned_twice(): i32 {
  const add = (a: i32) => (b: i32) => (c: i32): i32 => a * 100 + b * 10 + c;
  return add(1)(2)(3);
}

export function case_named_function(): i32[] {
  function twice(f: (n: i32) => i32, n: i32): i32 { return f(f(n)); }
  function inc(n: i32): i32 { return n + 1; }
  return [twice(inc, 5), twice((n) => n * n, 3)];
}

export function case_fewer_parameters(): i32[] {
  const f = (g: (a: i32, b: string) => i32): i32 => g(4, "s");
  return [f(() => 1), f((a) => a), f((a, b) => a + b.length)];
}

export function case_function_expression(): i32 {
  const fact = function f(n: i32): i32 { return n < 2 ? 1 : n * f(n - 1); };
  return fact(6);
}

export function case_sort_by(): string {
  const by = (key: (s: string) => i32): ((a: string, b: string) => i32) => (a, b) => key(a) - key(b);
  return ["ccc", "a", "bb"].sort(by((s) => s.length)).join();
}

export function case_choice_called(): i32 {
  const b = true as boolean;
  const f: Op = (x, y) => x - y;
  const g: Op = (x, y) => x + y;
  return (b ? f : g)(5, 3) * 10 + (!b ? f : g)(5, 3);
}

export function case_callback_result_ignored(): i32 {
  const log: i32[] = [];
  const each = (f: (n: i32) => void): void => { f(1); f(2); };
  each((n) => log.push(n));
  return log.length;
}

export function case_optional_callback(): i32[] {
  const run = (n: i32, f?: (n: i32) => i32): i32 => (f ? f(n) : n);
  return [run(1), run(1, (n) => n + 1)];
}

export function case_default_callback(): i32[] {
  const run = (n: i32, f: (n: i32) => i32 = (k) => k * 10): i32 => f(n);
  return [run(1), run(1, (n) => n + 1)];
}
