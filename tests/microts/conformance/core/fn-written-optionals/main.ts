// A function that writes an optional parameter: the caller sees the write, a missing argument is made anew.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Box { n: i32 }

type Node = { kind: "leaf"; n: i32 } | { kind: "list"; items: i32[] };

const addTo = (n: i32, xs: i32[] = []): i32[] => { xs.push(n); return xs; };
const mark = (b?: Box): i32 => { if (b) b.n += 1; return b?.n ?? -1; };

const markNull = (b: Box | null): i32 => {
  if (b === null) return -1;
  b.n *= 2;
  return b.n;
};

const grow = (t: [i32, i32] = [0, 0]): i32 => {
  t[0] += 1;
  t[1] += t[0];
  return t[1];
};

const raise = (s: Node = { kind: "leaf", n: 0 }): i32 => {
  if (s.kind === "leaf") { s.n++; return s.n; }
  s.items.push(1);
  return s.items.length;
};

const pop = (xs: i32[] | undefined): i32 => xs?.pop() ?? -1;
const touch = (b: Box | undefined, by: i32): void => { if (b !== undefined) b.n += by; };

export function case_array_default(): string {
  const xs: i32[] = [1];
  addTo(2, xs);
  return xs.join() + "/" + addTo(5).join() + "/" + addTo(6).join();
}

export function case_object(): i32[] {
  const b: Box = { n: 1 };
  return [mark(b), mark(), mark(undefined), b.n];
}

export function case_null(): i32[] {
  const b: Box = { n: 4 };
  return [markNull(b), markNull(null), b.n];
}

export function case_tuple(): i32[] {
  const t: [i32, i32] = [1, 1];
  return [grow(t), grow(), grow(t), ...t];
}

export function case_union(): i32[] {
  const a: Node = { kind: "leaf", n: 5 };
  const b: Node = { kind: "list", items: [1] };
  return [raise(a), raise(a), raise(), raise(b), raise(b)];
}

export function case_optional_array(): i32[] {
  const xs: i32[] = [1, 2];
  return [pop(xs), pop(undefined), pop(xs), pop(xs)];
}

export function case_passed_on(): i32 {
  const outer = (b?: Box): void => { touch(b, 1); touch(b, 2); };
  const b: Box = { n: 0 };
  outer(b);
  outer();
  return b.n;
}

export function case_field(): i32 {
  const o: { b?: Box } = { b: { n: 1 } };
  touch(o.b, 5);
  const p: { b?: Box } = {};
  touch(p.b, 5);
  return o.b?.n ?? 0;
}

export function case_element(): i32[] {
  const bs: Box[] = [{ n: 1 }, { n: 2 }];
  touch(bs[1], 5);
  touch(bs[7], 5);
  return bs.map((b) => b.n);
}

export function case_found(): i32[] {
  const bs: Box[] = [{ n: 1 }, { n: 2 }];
  touch(bs.find((b) => b.n === 2), 10);
  touch(bs.find((b) => b.n === 99), 10);
  return bs.map((b) => b.n);
}

export function case_variable_optional(): i32[] {
  const f = (b: Box | undefined): i32 => {
    touch(b, 3);
    mark(b);
    return b?.n ?? -1;
  };
  return [f({ n: 1 }), f(undefined)];
}

export function case_null_field(): i32 {
  const o: { b: Box | null } = { b: { n: 3 } };
  markNull(o.b);
  o.b = null;
  return markNull(o.b);
}

export function case_callback(): i32 {
  const each = (b: Box | undefined, f: (b: Box) => void): void => { if (b) f(b); };
  const b: Box = { n: 1 };
  each(b, (x) => { x.n = 8; });
  each(undefined, (x) => { x.n = 9; });
  return b.n;
}
