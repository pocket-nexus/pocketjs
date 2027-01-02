// A conversion below an array, a tuple or an absent value.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface Point { x: i32; y: i32 }
interface Named { x: i32; y: i32; name: string }

type Pair = [Point, string];

export function case_tuple(): string {
  const a: [Named, string] = [{ x: 1, y: 2, name: "p" }, "s"];
  const show = (p: Pair): string => `${p[0].x}${p[1]}`;
  return show([a[0], a[1]]);
}

export function case_tuple_as_array(): i32 {
  const t = [1, 2, 3] as const;
  let s: i32 = 0;
  for (const x of t) s += x;
  return s;
}

export function case_fixed_as_array(): i32 {
  const sum = (xs: readonly i32[]): i32 => xs.reduce((a, b) => a + b, 0);
  const t = [1, 2, 3] as const;
  return sum(t);
}

export function case_option_of_tuple(): string {
  const f = (n: i32): [i32, string] | undefined => (n > 0 ? [n, "a"] : undefined);
  const g = (t: readonly [i32, string] | undefined): string => (t ? `${t[0]}${t[1]}` : "-");
  return g(f(1)) + g(f(0));
}

export function case_array_of_options(): string[] {
  const xs: i32[] = [1, 2];
  const ys: readonly (i32 | undefined)[] = xs;
  return ys.map((y) => (y === undefined ? "-" : `${y}`));
}

export function case_literal_union_to_text(): string[] {
  const ws: ("a" | "b")[] = ["a", "b"];
  const ts: readonly string[] = ws;
  return ts.map((t) => t + "!");
}

export function case_undefined_to_null(): string {
  const f = (x: i32 | undefined): i32 | null => x ?? null;
  return `${f(1)} ${f(undefined)}`;
}

export function case_narrow_object(): i32 {
  const named: Named[] = [{ x: 1, y: 2, name: "a" }, { x: 3, y: 4, name: "b" }];
  const sum = (ps: readonly Point[]): i32 => {
    let s: i32 = 0;
    for (const p of ps) s += p.x * p.y;
    return s;
  };
  return sum(named);
}

export function case_literal_tree(): { a: f64[]; b: (i32 | undefined)[] } {
  const c = (n: i32): { a: f64[]; b: (i32 | undefined)[] } => ({ a: n > 0 ? [1, 2] : [0.5], b: [n, undefined] });
  return c(1);
}

export function case_cond_of_literals(): f64 {
  const f = (b: boolean): f64 => { const v: f64 = b ? 1 : 2; return v / 4; };
  return f(true) + f(false);
}

export function case_cond_of_cond(): f64[] {
  const f = (n: i32): f64 => (n > 1 ? (n > 2 ? 3 : 2) : n > 0 ? 1 : 0.5);
  return [f(0), f(1), f(2), f(3)];
}
