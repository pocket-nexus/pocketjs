// A name of an element, and operations that add, remove or move elements of its array.
import { type i32, clear, truncate, insert, removeAt, fillRange, copyRange } from "@pocketjs/framework/solid/std";

interface P { n: i32 }

const mk = (...ns: i32[]): P[] => ns.map((n) => ({ n }));
const text = (ps: readonly P[]): string => ps.map((p) => p.n).join();

export function case_clear_then_write(): string {
  const a = mk(1, 2);
  const p = a[0]!;
  clear(a);
  p.n = 9;
  a.push(p);
  return text(a);
}

export function case_length_zero_then_write(): string {
  const a = mk(1, 2);
  const p = a[1]!;
  a.length = 0;
  p.n = 8;
  return `${p.n} ${a.length}`;
}

export function case_insert_then_write(): string {
  const a = mk(1, 3);
  const p: P = { n: 2 };
  insert(a, 1, p);
  a[1]!.n = 5;
  return text(a);
}

export function case_remove_then_write(): string {
  const a = mk(1, 2, 3);
  const p = removeAt(a, 1);
  p.n = 9;
  return `${text(a)} ${p.n}`;
}

export function case_move_between(): string {
  const a = mk(1, 2, 3);
  const b: P[] = [];
  while (a.length > 0) {
    const p = a.pop()!;
    p.n *= 2;
    b.push(p);
  }
  for (const p of b) p.n++;
  return `${text(a)}|${text(b)}`;
}

export function case_shift_all(): string {
  const a = mk(1, 2, 3);
  const b: P[] = [];
  while (a.length) b.push(a.shift()!);
  b[0]!.n = 0;
  return text(b);
}

export function case_fill_range_scalars(): i32[] {
  const a: i32[] = [1, 2, 3, 4];
  fillRange(a, 1, 3, 0);
  const c: i32[] = [0, 0, 0, 0];
  copyRange(c, 1, a, 0, 3);
  return [...a, ...c];
}

export function case_splice_moves(): string {
  const a = mk(1, 2, 3, 4);
  const cut = a.splice(1, 2);
  for (const p of cut) p.n *= 10;
  a.push(...cut);
  return text(a);
}

export function case_swap_through_temp(): string {
  const a = mk(1, 2);
  const t = a[0]!;
  a[0] = a[1]!;
  a[1] = t;
  a[0]!.n = 5;
  a[1]!.n = 6;
  return text(a);
}

export function case_rotate(): string {
  const a = mk(1, 2, 3);
  a.push(a.shift()!);
  a[2]!.n = 9;
  a.unshift(a.pop()!);
  a[0]!.n++;
  return text(a);
}

export function case_keyed_alias(): string {
  type K = "a" | "b";
  const r: Record<K, P> = { a: { n: 1 }, b: { n: 2 } };
  const bump = (k: K): void => {
    const p = r[k];
    p.n++;
    p.n *= 3;
  };
  bump("a");
  bump("b");
  bump("b");
  return `${r.a.n} ${r.b.n}`;
}

export function case_keyed_replaced(): string {
  type K = "a" | "b";
  const r: Record<K, P> = { a: { n: 1 }, b: { n: 2 } };
  const put = (k: K, n: i32): void => { const old = r[k]; r[k] = { n: old.n + n }; };
  put("a", 5);
  put("b", 6);
  return `${r.a.n} ${r.b.n}`;
}

export function case_tuple_alias(): string {
  const t: [P, P] = [{ n: 1 }, { n: 2 }];
  const p = t[0];
  p.n = 5;
  const q = t[1];
  q.n += p.n;
  return `${t[0].n} ${t[1].n}`;
}

export function case_tuple_swap(): string {
  const t: [P, P] = [{ n: 1 }, { n: 2 }];
  const x = t[0];
  t[0] = t[1];
  t[1] = x;
  t[0].n = 9;
  return `${t[0].n} ${t[1].n}`;
}

export function case_conditional_alias(): i32 {
  const a: P = { n: 1 };
  const pick = (q: P | undefined): P => q ?? { n: 50 };
  const r = pick(a);
  return r.n + a.n;
}

export function case_reverse_then_write(): string {
  const a = mk(1, 2, 3);
  a.reverse();
  a[0]!.n = 7;
  return text(a);
}

export function case_sort_then_write(): string {
  const a = mk(3, 1, 2);
  a.sort((x, y) => x.n - y.n);
  a[0]!.n = 7;
  return text(a);
}

export function case_nested_array(): string {
  const g: P[][] = [mk(1), mk(2, 3)];
  const row = g[1]!;
  row.push({ n: 4 });
  row[0]!.n = 8;
  g.push(row.splice(0, 1));
  return g.map(text).join("/");
}

export function case_option_field_taken(): string {
  interface B { p: P | undefined }
  const b: B = { p: { n: 1 } };
  const q = b.p;
  b.p = undefined;
  if (q) q.n = 4;
  return `${q?.n} ${b.p === undefined}`;
}

export function case_null_field_taken(): string {
  interface B { p: P | null }
  const b: B = { p: { n: 1 } };
  const q = b.p;
  b.p = null;
  if (q !== null) q.n = 4;
  return `${q?.n} ${b.p === null}`;
}
