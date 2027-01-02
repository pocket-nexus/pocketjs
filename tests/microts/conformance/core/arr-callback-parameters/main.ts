// Callbacks that use the position, the array, or an outer variable that they write.
import type { f64, i32 } from "@pocketjs/framework/solid/std";

interface P { n: i32 }

export function case_array_read(): i32[] {
  const xs: i32[] = [1, 2, 3];
  return xs.map((x, i, all) => x + all[all.length - 1 - i]!);
}

export function case_array_filter(): i32[] {
  const xs: i32[] = [1, 2, 1, 3, 2];
  return xs.filter((x, i, all) => all.indexOf(x) === i);
}

export function case_reduce_index(): i32 {
  const xs: i32[] = [4, 5];
  return xs.reduce((sum, x, i, all) => sum + x * i + all.length, 0);
}

export function case_reduce_object(): P {
  const xs: i32[] = [4, 5];
  return xs.reduce((p: P, x) => { p.n += x; return p; }, { n: 1 });
}

export function case_reduce_array(): i32[] {
  const xs: i32[] = [1, 2, 3];
  return xs.reduce((out: i32[], x) => { if (x !== 2) out.push(x); return out; }, []);
}

export function case_reduce_text(): string {
  return ["a", "b"].reduce((s, x) => x + s, "!");
}

export function case_reduce_void(): i32 {
  let n: i32 = 0;
  const xs: i32[] = [1, 2];
  xs.forEach((x, i) => void (n += x * (i + 1)));
  return n;
}

export function case_flat_map_absent(): i32[] {
  const xs: i32[] = [1, 2, 3];
  return xs.flatMap((x) => (x === 2 ? [] : [x, -x]));
}

export function case_from_array(): string[] {
  const xs: i32[] = [1, 2];
  return Array.from(xs, (x, i) => `${i}:${x}`);
}

export function case_sort_stable(): string {
  const ps = ["b1", "a1", "b0", "a0"];
  return ps.sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0)).join();
}

export function case_sort_float(): f64[] {
  const xs: f64[] = [2.5, -1, 0.5];
  return xs.sort((a, b) => b - a);
}

export function case_callback_reused(): i32[] {
  const twice = (x: i32): i32 => x * 2;
  const xs: i32[] = [1, 2];
  return [...xs.map(twice), ...xs.map(twice).map(twice)];
}

export function case_early_return(): i32 {
  const f = (xs: i32[]): i32 => { for (const x of xs) { if (x > 1) return x; } return -1; };
  return f([0, 5, 9]) + f([]);
}

export function case_nested_callbacks(): i32 {
  const g: i32[][] = [[1, 2], [3]];
  let s: i32 = 0;
  g.forEach((r, y) => r.forEach((v, x) => { s += v * (x + 1) * (y + 1); }));
  return s;
}

export function case_written_counter(): i32[] {
  let runs: i32 = 0;
  const xs: i32[] = [3, 1, 2];
  const ok = xs.some((x) => { runs++; return x === 1; });
  return [runs, ok ? 1 : 0];
}

export function case_find_last(): string {
  const xs = ["a", "bb", "cc"];
  return `${xs.findLast((x) => x.length === 2)} ${xs.findLast((x) => x === "z")}`;
}
