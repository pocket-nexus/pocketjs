// Destructuring in declarations, assignments, loops and parameters.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

export function case_nested_assign(): string {
  let a: i32 = 0;
  let b: i32 = 0;
  let c = "";
  const o = { p: [1, 2] as [i32, i32], q: { s: "x" } };
  ({ p: [a, b], q: { s: c } } = o);
  return `${a}${b}${c}`;
}

export function case_default_assign(): string {
  let a: i32 = 0;
  let b: i32 = 0;
  const xs: i32[] = [1];
  [a = 7, b = 8] = xs;
  return `${a}${b}`;
}

export function case_rest_assign(): i32[] {
  let a: i32 = 0;
  let r: i32[] = [];
  const xs: [i32, i32, i32] = [1, 2, 3];
  [a, ...r] = xs;
  return [a, ...r];
}

export function case_swap(): i32[] {
  let a: i32 = 1;
  let b: i32 = 2;
  [a, b] = [b, a];
  return [a, b];
}

export function case_swap_elements(): i32[] {
  const xs: i32[] = [1, 2, 3];
  [xs[0], xs[2]] = [xs[2]!, xs[0]!];
  return xs;
}

export function case_swap_fields(): i32[] {
  const o = { a: 1 as i32, b: 2 as i32 };
  [o.a, o.b] = [o.b, o.a];
  return [o.a, o.b];
}

export function case_for_of_pattern(): i32 {
  let s: i32 = 0;
  const xs: [i32, i32][] = [[1, 2], [3, 4]];
  for (const [a, b] of xs) s += a * b;
  return s;
}

export function case_for_of_object_pattern(): string {
  let s = "";
  for (const { k, v = "-" } of [{ k: "a" }, { k: "b", v: "B" }] as { k: string; v?: string }[]) s += k + v;
  return s;
}

export function case_for_of_assign_existing(): i32 {
  let x: i32 = 0;
  const xs: i32[] = [1, 2, 3];
  for (x of xs) { if (x === 2) break; }
  return x;
}

export function case_for_of_assign_pattern(): i32 {
  let a: i32 = 0;
  let b: i32 = 0;
  const xs: [i32, i32][] = [[1, 2], [3, 4]];
  for ([a, b] of xs) {}
  return a * 10 + b;
}

export function case_string_pattern(): string {
  const [a, b, ...r] = "xyzw";
  return `${b}${a}${r.join("-")}`;
}

export function case_parameter_pattern_default(): i32 {
  const f = ({ a, b = 5 }: { a: i32; b?: i32 } = { a: 1 }): i32 => a * 10 + b;
  return f() * 10000 + f({ a: 2, b: 3 });
}

export function case_array_parameter_pattern(): i32 {
  const f = ([a = 9, b = 8]: i32[] = []): i32 => a * 10 + b;
  return f() * 1000 + f([1]);
}

export function case_skipped(): i32[] {
  const [, b, , d] = [1, 2, 3, 4] as i32[];
  return [b ?? 0, d ?? 0];
}

export function case_object_rest(): { b: i32; c: string } {
  const { a, ...r } = { a: 1 as i32, b: 2 as i32, c: "x" };
  return r;
}

export function case_rename_nested(): string {
  const { a: { b: [x, { c: y }] } } = { a: { b: ["p", { c: "q" }] as [string, { c: string }] } };
  return x + y;
}

export function case_default_evaluated_late(): string {
  const log: string[] = [];
  const d = (s: string): string => { log.push(s); return s; };
  const { a = d("A"), b = d("B") } = { a: "x" } as { a?: string; b?: string };
  return a + b + log.join();
}

export function case_pattern_of_call(): i32 {
  let calls: i32 = 0;
  const f = (): [i32, i32] => { calls++; return [3, 4]; };
  const [a, b] = f();
  const [] = f();
  return calls * 100 + a * 10 + b;
}

export function case_computed_key(): i32 {
  const k = "a";
  const { [k]: v } = { a: 5 as i32 };
  return v;
}

export function case_null_default(): string {
  const { a = "d" } = { a: null } as { a?: string | null };
  return `${a}`;
}

export function case_assignment_value(): i32 {
  let a: i32 = 0;
  let b: i32 = 0;
  const r = ([a, b] = [4, 5] as [i32, i32]);
  return r[0] + r[1] + a + b;
}
