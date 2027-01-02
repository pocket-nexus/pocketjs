// Operations of arrays whose elements can be absent.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface P { n: i32 }

const numbers = (): (i32 | undefined)[] => [3, undefined, 1];
const names = (): (string | null)[] => ["b", null, "a"];

export function case_sort_default(): string {
  const xs: (string | undefined)[] = ["b", undefined, "a"];
  xs.sort();
  return xs.map((x) => x ?? "-").join();
}

export function case_sort_by(): string {
  const xs = names();
  xs.sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0));
  return xs.map((x) => x ?? "-").join();
}

export function case_find(): string {
  const xs = numbers();
  const a = xs.find((x) => x === undefined);
  const b = xs.find((x) => x !== undefined && x < 3);
  return `${a} ${b}`;
}

export function case_find_index(): i32[] {
  const xs = names();
  return [xs.findIndex((x) => x === null), xs.findLastIndex((x) => x !== null), xs.indexOf(null), xs.indexOf("a"), xs.lastIndexOf("z")];
}

export function case_includes(): boolean[] {
  return [numbers().includes(undefined), names().includes(null), numbers().includes(1), names().includes("c")];
}

export function case_join(): string {
  return names().join("/") + numbers().join();
}

export function case_reduce(): i32 {
  return numbers().reduce<i32>((sum, x) => sum + (x ?? 10), 0);
}

export function case_filter(): i32[] {
  return numbers().filter((x) => x !== undefined).map((x) => x + 1);
}

export function case_map_to_option(): string {
  const ys = [1, 2, 3].map((x): i32 | undefined => (x % 2 === 0 ? undefined : x as i32));
  return ys.map((y) => `${y}`).join();
}

export function case_pop_shift(): string {
  const xs = names();
  const a = xs.pop();
  const b = xs.pop();
  const c = xs.shift();
  const d = xs.shift();
  return `${a} ${b} ${c} ${d}`;
}

export function case_objects(): i32 {
  const ps: (P | null)[] = [{ n: 1 }, null, { n: 2 }];
  let s: i32 = 0;
  for (const p of ps) { if (p) { p.n *= 10; s += p.n; } }
  const first = ps[0];
  if (first) first.n++;
  return s * 100 + (ps[0]?.n ?? 0);
}

export function case_fill_absent(): i32 {
  const ps: (P | undefined)[] = new Array<P | undefined>(3).fill(undefined);
  ps[1] = { n: 4 };
  let s: i32 = 0;
  ps.forEach((p, i) => { s += p === undefined ? 1 : p.n * 10 + i; });
  return s;
}

export function case_at(): string {
  const xs = names();
  return `${xs.at(-1)} ${xs.at(1)} ${xs.at(7)}`;
}

export function case_some_every(): boolean[] {
  const xs = numbers();
  return [xs.some((x) => x === undefined), xs.every((x) => x !== undefined), xs.some((x) => (x ?? 0) > 5)];
}

export function case_reverse_slice(): string {
  return numbers().reverse().slice(1).map((x) => x ?? 0).join();
}

export function case_flat(): string {
  const xs: (i32 | undefined)[][] = [[1, undefined], [], [3]];
  return xs.flat().map((x) => x ?? 0).join();
}

export function case_flat_map_scalar(): i32[] {
  const xs: i32[] = [1, 2];
  return xs.flatMap((x) => [x, x * 10]);
}

export function case_float_elements(): f64[] {
  const xs: (f64 | null)[] = [0.5, null];
  return xs.map((x) => (x === null ? -1 : x * 2));
}

export function case_boolean_elements(): string {
  const xs: (boolean | undefined)[] = [true, undefined, false];
  return xs.map((x) => (x === undefined ? "?" : x ? "1" : "0")).join("");
}
