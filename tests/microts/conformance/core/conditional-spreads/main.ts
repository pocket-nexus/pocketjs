// A spread whose operand is chosen, absent, an array of a fixed length or a call.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Style { color: string; size: i32; bold?: boolean }

const base: Style = { color: "red", size: 1 };

export function case_and_object(): Style[] {
  const f = (b: boolean): Style => ({ ...base, ...(b && { size: 9, bold: true }) });
  return [f(true), f(false)];
}

export function case_conditional_object(): Style[] {
  const f = (b: boolean): Style => ({ ...base, ...(b ? { color: "blue" } : { size: 5 }) });
  return [f(true), f(false)];
}

export function case_conditional_empty(): Style[] {
  const f = (b: boolean): Style => ({ ...base, ...(b ? { color: "blue" } : {}) });
  return [f(true), f(false)];
}

export function case_undefined_object(): Style[] {
  const f = (p: Partial<Style> | undefined): Style => ({ ...base, ...p });
  return [f({ size: 3 }), f(undefined)];
}

export function case_two_literals(): i32 {
  const a = { x: 1 as i32, y: 2 as i32 };
  const b = { y: 5 as i32, z: 6 as i32 };
  const c = { ...a, ...b, x: 7 as i32 };
  return c.x * 100 + c.y * 10 + c.z;
}

export function case_call_object(): string {
  const log: string[] = [];
  const f = (s: string): { s: string } => { log.push(s); return { s }; };
  const r = { a: log.push("a") as i32, ...f("f"), b: log.push("b") as i32 };
  return `${r.a}${r.s}${r.b}${log.join("")}`;
}

export function case_array_conditional(): i32[] {
  const f = (b: boolean): i32[] => [1, ...(b ? [2, 3] : []), 4];
  return [...f(true), ...f(false)];
}

export function case_tuple_into_array(): i32[] {
  const t: [i32, i32] = [1, 2];
  return [0, ...t, 3];
}

export function case_tuple_into_tuple(): [i32, string, boolean] {
  const t: [i32, string] = [1, "a"];
  return [...t, true];
}

export function case_tuple_call_into_tuple(): [i32, i32, i32] {
  let n: i32 = 0;
  const t = (): [i32, i32] => { n++; return [n, n * 10]; };
  return [5, ...t()];
}

export function case_const_into_tuple(): [i32, i32, i32] {
  const t = [7, 8] as const;
  return [...t, 9];
}

export function case_text_into_array(): string[] {
  return [..."ab", "c", ..."de"];
}

export function case_array_of_objects(): i32 {
  const xs: Style[] = [base];
  const ys = [...xs, { ...base, size: 4 }];
  let s: i32 = 0;
  for (const y of ys) s += y.size;
  return s;
}

export function case_nullish_array(): i32[] {
  const f = (xs: i32[] | undefined): i32[] => [0, ...(xs ?? [])];
  return [...f([1]), ...f(undefined)];
}

export function case_spread_then_change(): string {
  const a: i32[] = [1, 2];
  const b = [...a];
  b[0] = 9;
  a.push(3);
  return a.join() + "/" + b.join();
}

export function case_shorthand_and_computed(): i32 {
  const size: i32 = 3;
  const o = { size, ["depth"]: 4 as i32, 7: 5 as i32, "a-b": 6 as i32 };
  return o.size + o.depth + o[7] + o["a-b"];
}

export function case_nested_spread(): i32 {
  const o = { a: { n: 1 as i32, m: 2 as i32 }, k: 3 as i32 };
  const p = { ...o, a: { ...o.a, n: 10 as i32 } };
  return p.a.n + p.a.m + p.k + o.a.n;
}

export function case_class_instance(): i32 {
  const p = { ...new Pt(1, 2), y: 8 as i32 };
  return p.x * 10 + p.y;
}

class Pt {
  constructor(public x: i32, public y: i32) {}
}
