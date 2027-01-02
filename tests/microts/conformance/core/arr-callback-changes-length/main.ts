// A callback changes the length of the array it runs over: removed elements are not visited, added ones neither.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_for_each_removes(): i32[] {
  const xs: i32[] = [1, 2, 3, 4];
  const seen: i32[] = [];
  xs.forEach((x) => { seen.push(x); if (x === 2) xs.pop(); });
  return seen;
}

export function case_for_each_appends(): i32[] {
  const xs: i32[] = [1, 2];
  const seen: i32[] = [];
  xs.forEach((x) => { seen.push(x); xs.push(x * 10); });
  return [...seen, xs.length];
}

export function case_filter_removes(): i32[] {
  const xs: i32[] = [1, 2, 3, 4];
  return xs.filter((x) => { if (x === 1) { xs.pop(); xs.pop(); } return true; });
}

export function case_some_removes(): boolean {
  const xs: i32[] = [1, 2, 3];
  return xs.some((x) => { if (x === 1) xs.pop(); return x === 3; });
}

export function case_reduce_removes(): i32 {
  const xs: i32[] = [1, 2, 3];
  return xs.reduce((s, x) => { if (x === 1) xs.pop(); return s + x; }, 0);
}

export function case_map_appends(): i32[] {
  const xs: i32[] = [1, 2];
  const ys = xs.map((x) => { xs.push(0); return x + 1; });
  return [...ys, xs.length];
}

// @differs: the array of the guest has a hole for the element that is not visited; native value [2,3]
export function case_map_removes(): i32[] {
  const xs: i32[] = [1, 2, 3];
  return xs.map((x) => { if (x === 1) xs.pop(); return x + 1; });
}
