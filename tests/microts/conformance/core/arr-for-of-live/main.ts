// An array iterator reads the length and the element at each step, so the body sees its own writes.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_push_during_iteration(): i32[] {
  const values: i32[] = [1, 2, 3];
  for (const value of values) {
    if (value < 3) values.push(value + 2);
  }
  return values;
}

export function case_worklist(): i32[] {
  const edges: i32[][] = [[1, 2], [3], [3, 4], [], [0]];
  const reached: i32[] = [0];
  for (const node of reached) {
    for (const next of edges[node] ?? []) {
      if (!reached.includes(next)) reached.push(next);
    }
  }
  return reached;
}

export function case_write_ahead(): i32[] {
  const values: i32[] = [1, 1, 1, 1];
  const seen: i32[] = [];
  let index: i32 = 0;
  for (const value of values) {
    seen.push(value);
    if (index + 1 < values.length) values[index + 1] = value * 2;
    index++;
  }
  return seen;
}

export function case_pop_during_iteration(): i32[] {
  const values: i32[] = [1, 2, 3, 4];
  const seen: i32[] = [];
  for (const value of values) {
    seen.push(value);
    values.pop();
  }
  return seen;
}

export function case_shift_during_iteration(): i32[] {
  const values: i32[] = [1, 2, 3, 4];
  const seen: i32[] = [];
  for (const value of values) {
    seen.push(value);
    values.shift();
  }
  return seen;
}

// The callback methods read the length once, before the first call.
export function case_for_each_ignores_pushed_elements(): i32[] {
  const values: i32[] = [1, 2];
  let calls: i32 = 0;
  values.forEach((value) => {
    calls += 1;
    values.push(value * 10);
  });
  return [calls, ...values];
}
