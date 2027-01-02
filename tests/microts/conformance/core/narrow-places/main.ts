// A test of a place holds for later reads of the same place: tuple parts, keyed fields, elements, variables of a module.
import type { i32 } from "@pocketjs/framework/solid/std";

type Key = "a" | "b";

enum Slot { Left, Right }

interface Leaf { tag: 1; n: i32 }
interface Fork { tag: 2; kids: Shape[] }
interface Nothing { tag: 3 }

type Shape = Leaf | Fork | Nothing;

interface Cfg { name: string | null; size?: i32; inner: { limit: i32 | undefined } }

let current: string | null = "now";
const shared: Cfg = { name: "s", inner: { limit: 4 } };

export function case_tuple_part(): string {
  const f = (t: [string | undefined, i32 | undefined]): string => {
    if (t[0] !== undefined && t[1] !== undefined) return t[0].repeat(t[1]);
    return t[0] ?? "-";
  };
  return f(["ab", 2]) + f(["c", undefined]) + f([undefined, 1]);
}

export function case_keyed_by_name(): i32 {
  const r: Record<Key, i32 | null> = { a: 3, b: null };
  let s: i32 = 0;
  if (r.a !== null) s += r.a;
  if (r.b !== null) s += r.b; else s += 10;
  return s;
}

export function case_keyed_by_variable(): i32[] {
  const r: Record<Key, i32 | null> = { a: 3, b: null };
  const f = (k: Key): i32 => { if (r[k] === null) return -1; return r[k] + 1; };
  return [f("a"), f("b")];
}

export function case_keyed_by_enum(): i32[] {
  const r: Record<Slot, i32 | undefined> = { [Slot.Left]: 5, [Slot.Right]: undefined };
  const f = (k: Slot): i32 => { const v = r[k]; return v === undefined ? 0 : v; };
  const left = r[Slot.Left];
  return [f(Slot.Left), f(Slot.Right), left ?? 9];
}

export function case_field_of_field(): i32[] {
  const f = (c: Cfg): i32 => {
    if (c.inner.limit === undefined) return 0;
    if (c.size !== undefined && c.size > c.inner.limit) return c.inner.limit;
    return c.size ?? -1;
  };
  return [f(shared), f({ name: null, size: 9, inner: { limit: 5 } }), f({ name: null, size: 2, inner: { limit: 5 } }), f({ name: null, inner: { limit: undefined } })];
}

export function case_module_variable(): string {
  const read = (): string => { if (current === null) return "none"; return current.toUpperCase(); };
  const a = read();
  current = null;
  const b = read();
  current = "now";
  return a + b;
}

export function case_module_field(): string {
  if (shared.name === null) return "none";
  return shared.name + (shared.inner.limit !== undefined ? shared.inner.limit + 1 : 0);
}

export function case_element_read_once(): string {
  const xs: (string | null)[] = ["a", null];
  let s = "";
  for (let i: i32 = 0; i < xs.length; i++) {
    const x = xs[i];
    if (x === undefined) break;
    s += x === null ? "-" : x;
  }
  return s;
}

export function case_union_by_number(): i32 {
  const sum = (s: Shape): i32 => {
    switch (s.tag) {
      case 1: return s.n;
      case 2: {
        let t: i32 = 0;
        for (const kid of s.kids) t += sum(kid);
        return t;
      }
      case 3: return 100;
    }
  };
  return sum({ tag: 2, kids: [{ tag: 1, n: 4 }, { tag: 2, kids: [{ tag: 1, n: 5 }] }, { tag: 3 }] });
}

export function case_not_and_or(): string[] {
  const f = (a: string | null, b: string | null): string => {
    if (!(a !== null && b !== null)) return "missing";
    return a + b;
  };
  const g = (a: string | null, b: string | null): string => {
    if (a === null || b === null) return "missing";
    return b + a;
  };
  return [f("x", "y"), f("x", null), g("x", "y"), g(null, "y")];
}

export function case_kept_test(): i32[] {
  const f = (x: i32 | undefined): i32 => {
    const has = x !== undefined;
    if (has) return x * 2;
    return 0;
  };
  return [f(4), f(undefined)];
}

export function case_kept_not(): i32[] {
  const f = (x: i32 | undefined): i32 => {
    const none = x === undefined;
    if (!none) return x * 2;
    return 0;
  };
  return [f(4), f(undefined)];
}

export function case_conditional_test(): string[] {
  const f = (x: string | null, loud: boolean): string => ((loud ? x !== null : false) ? "loud" : x === null ? "none" : x);
  return [f("a", true), f("a", false), f(null, true)];
}

export function case_boolean_literal(): string[] {
  const f = (b: boolean | null): string => {
    if (b === null) return "nil";
    if (b === false) return "off";
    return b ? "on" : "never";
  };
  return [f(null), f(false), f(true)];
}

export function case_assigned_then_read(): i32 {
  let x: i32 | undefined;
  x = 4;
  const y: i32 = x;
  x = undefined;
  return y + (x ?? 1);
}

export function case_loose_comparison(): string[] {
  const f = (x: string | null | undefined): string => { if (x == null) return "nothing"; return x; };
  return [f("a"), f(null), f(undefined)];
}

export function case_compared_to_each_other(): string[] {
  const f = (x: string | undefined, y: string): string => (x === y ? x + "!" : "?");
  return [f("a", "a"), f(undefined, "a")];
}

export function case_in_arguments(): i32 {
  const add = (a: i32, b: i32): i32 => a + b;
  const f = (x: i32 | undefined): i32 => (x === undefined ? 0 : add(x, x));
  return f(3) + f(undefined);
}
