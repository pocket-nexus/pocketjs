// `equals` compares its arguments at the type they have in common, and not at the type a test before the call left for the first one.
import { equals, type f64, type i32 } from "@pocketjs/framework/solid/std";

type Shape = { kind: "none" } | { kind: "dot"; x: i32 };
type Point = { x: f64; y?: string };

const dot = (x: i32): Shape => ({ kind: "dot", x });
const positive = (n: i32): i32 | undefined => (n > 0 ? n : undefined);
const mode = (n: i32): "a" | "b" => (n > 0 ? "a" : "b");

export function case_members(): boolean[] {
  const none: Shape = { kind: "none" };
  return [equals(none, dot(1)), equals(dot(1), none), equals(none, none)];
}

export function case_absent(): boolean[] {
  const a: i32 | undefined = 1;
  return [equals(a, positive(0)), equals(a, positive(1)), equals(positive(0), a)];
}

export function case_after_test(): boolean {
  const a = dot(1);
  if (a.kind !== "dot") return true;
  const b: Shape = { kind: "none" };
  return equals(a, b);
}

export function case_present_beside_optional(): boolean[] {
  const a: i32 = 1;
  return [equals(a, positive(1)), equals(positive(1), a), equals(a, positive(0))];
}

export function case_literal_first(): boolean[] {
  const p: Point = { x: 1.5 };
  return [equals({ x: 1.5 }, p), equals({ x: 2 }, p), equals(p, { x: 1.5 }), equals(p, { x: 1.5, y: "a" })];
}

export function case_narrowed_field(): boolean {
  const o: { s: Shape } = { s: dot(1) };
  if (o.s.kind === "none") return true;
  const b: Shape = { kind: "none" };
  return equals(o.s, b);
}

export function case_narrowed_both(): boolean {
  const a: i32 | null = 1;
  const b: i32 | null = 1;
  return equals(a, b);
}

export function case_empty(): boolean[] {
  const xs: i32[] = [1];
  const ys: i32[] = [];
  return [equals(xs, []), equals([], ys)];
}

export function case_literals(): boolean[] {
  const m = mode(1);
  return [equals(m, "a"), equals(m, mode(0)), equals("b", m)];
}

export function case_numbers(): boolean[] {
  const x: f64 = 1.5;
  const n: i32 = 2;
  return [equals(1.5, x), equals(x, 2), equals(2, n), equals(n, 3)];
}

export function case_arrays_of_absent(): boolean[] {
  const xs: (i32 | undefined)[] = [1, undefined];
  return [equals(xs, [1, undefined]), equals(xs, [1, 2])];
}

export function case_absent_literal(): boolean[] {
  return [equals(positive(0), undefined), equals(positive(1), undefined)];
}
