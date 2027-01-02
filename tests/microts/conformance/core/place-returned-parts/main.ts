// A function returns a part of its argument at a position that the caller, a capture or the module gives.
import type { i32 } from "@pocketjs/framework/solid/std";

interface P { n: i32 }

interface Deep {
  rows: P[][];
  pair: [P, P];
  maybe: P | undefined;
  by: Record<"l" | "r", P>;
  nil: P | null;
}

type Key = "l" | "r";

const deep = (): Deep => ({ rows: [[{ n: 1 }, { n: 2 }], [{ n: 3 }]], pair: [{ n: 4 }, { n: 5 }], maybe: { n: 6 }, by: { l: { n: 7 }, r: { n: 8 } }, nil: null });
const store: Deep = deep();
const cell = (d: Deep, y: i32, x: i32): P => d.rows[y]![x]!;
const cellOr = (d: Deep, y: i32, x: i32): P | undefined => d.rows[y]?.[x];
const part = (d: Deep): P => d.pair[1];
const keyed = (d: Deep, k: Key): P => d.by[k];
const maybe = (d: Deep): P | undefined => d.maybe;
const nil = (d: Deep): P | null => d.nil;
const row = (y: i32): P[] => store.rows[y]!;
const last = (ps: P[]): P => ps[ps.length - 1]!;

export function case_two_positions(): i32 {
  const d = deep();
  cell(d, 0, 1).n += 10;
  const y: i32 = 1;
  cell(d, y, y - 1).n *= 2;
  return d.rows[0]![1]!.n * 100 + d.rows[1]![0]!.n;
}

export function case_optional_positions(): i32 {
  const d = deep();
  const a = cellOr(d, 0, 0);
  if (a) a.n = 50;
  const b = cellOr(d, 5, 0);
  const c = cellOr(d, 0, 9);
  return d.rows[0]![0]!.n + (b?.n ?? 1) + (c?.n ?? 2);
}

export function case_tuple_part(): i32 {
  const d = deep();
  part(d).n++;
  return d.pair[1].n;
}

export function case_keyed(): i32 {
  const d = deep();
  const k = (n: i32): Key => (n > 0 ? "l" : "r");
  keyed(d, k(1)).n = 1;
  keyed(d, k(0)).n += 1;
  keyed(d, "r").n *= 2;
  return d.by.l.n * 100 + d.by.r.n;
}

export function case_option_field(): i32 {
  const d = deep();
  const m = maybe(d);
  if (m !== undefined) m.n += 1;
  d.maybe!.n += 1;
  return d.maybe?.n ?? 0;
}

export function case_null_field(): string {
  const d = deep();
  const before = nil(d) === null;
  d.nil = { n: 3 };
  const p = nil(d);
  if (p !== null) p.n = 4;
  return `${before} ${d.nil.n}`;
}

export function case_module_row(): i32 {
  row(0)[1]!.n = 9;
  row(1).push({ n: 1 });
  last(row(1)).n += 5;
  return store.rows[0]![1]!.n * 100 + store.rows[1]!.length * 10 + store.rows[1]![1]!.n;
}

export function case_position_from_call(): i32 {
  const d = deep();
  let calls: i32 = 0;
  const at = (): i32 => { calls++; return 0; };
  cell(d, at(), at()).n = 7;
  return calls * 10 + d.rows[0]![0]!.n;
}

export function case_passed_through(): i32 {
  const d = deep();
  const inner = (ps: P[]): P => last(ps);
  inner(d.rows[0]!).n = 77;
  return d.rows[0]![1]!.n;
}

export function case_method(): i32 {
  const g = new Grid();
  g.at(1).n = 5;
  g.first.n += 2;
  return g.at(1).n * 10 + g.first.n;
}

class Grid {
  private ps: P[] = [{ n: 1 }, { n: 2 }];

  at(i: i32): P {
    return this.ps[i]!;
  }

  get first(): P {
    return this.ps[0]!;
  }
}
