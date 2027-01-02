// `satisfies` with an open set of keys checks the literal and guides its numbers. The value has the type of the literal.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

const T = { a: 1, b: 2 } satisfies Record<string, i32>;

export function case_numbers(): i32 {
  return T.a + T.b;
}

export function case_floats(): f64 {
  const t = { a: 1, b: 2 } satisfies Record<string, f64>;
  return t.a / 2;
}

export function case_index(): f64 {
  const t = { a: 1, b: 2.5 } satisfies { [name: string]: f64 };
  return t.a + t.b;
}

export function case_objects(): f64 {
  const t = { a: { w: 1 }, b: { w: 2 } } satisfies Record<string, { w: f64 }>;
  return t.a.w / 2 + t.b.w;
}

export function case_lists(): i32 {
  const t = { a: [], b: [1] } satisfies Record<string, i32[]>;
  return t.a.length + t.b.length;
}

export function case_keys(): string {
  const t = { a: "x", b: "y" } satisfies Record<string, string>;
  const k: keyof typeof t = "b";
  return t[k];
}

export function case_literal(): string {
  type L = "on" | "off";
  const t = { a: "on" } satisfies Record<string, L>;
  const l: L = t.a;
  return l;
}

export function case_nested(): i32 {
  const t = { a: { x: 1, y: 2 } } satisfies Record<string, Record<string, i32>>;
  return t.a.x + t.a.y;
}

export function case_closed(): f64 {
  const t = { a: 1 } satisfies { a: f64; b?: i32 };
  return t.a / 2;
}

export function case_partial(): i32 {
  const t = { a: 1 } satisfies Partial<Record<"a" | "b", i32>>;
  return t.a;
}

export function case_functions(): i32 {
  const t = { inc: (n) => n + 1, dec: (n) => n - 1 } satisfies Record<string, (n: i32) => i32>;
  return t.inc(5) * t.dec(5);
}

export function case_methods(): i32 {
  const t = { sizes: [1, 2, 3] } satisfies { [k: string]: readonly i32[] };
  return t.sizes.length;
}

export function case_list(): i32 {
  const t = [{ id: 1, n: "a" }] satisfies { id: i32; n: string }[];
  return t[0]!.id;
}

export function case_text(): string {
  const t = ["a"] satisfies readonly string[];
  return t[0]!;
}

export function case_expected(): i32 {
  const t: { a: i32 } = { a: 4 } satisfies Record<string, i32>;
  return t.a;
}
