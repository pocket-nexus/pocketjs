// Each iteration of a `for` statement with `let` has its own copy of the variable.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_escaping_closures(): i32[] {
  const readers: (() => i32)[] = [];
  for (let i: i32 = 0; i < 3; i++) readers.push(() => i);
  return readers.map((read) => read());
}

export function case_called_in_the_same_iteration(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0; i < 3; i++) {
    const read = (): i32 => i * 10;
    out.push(read());
  }
  return out;
}

export function case_inside_map(): i32[][] {
  const rows: i32[][] = [];
  for (let i: i32 = 1; i < 4; i++) rows.push([1, 2].map((value) => value * i));
  return rows;
}

// The step of the statement increments the variable of the next iteration.
export function case_assigned_before_the_capture(): i32[] {
  const readers: (() => i32)[] = [];
  for (let i: i32 = 0; i < 6; i++) {
    if (i === 2) i = 4;
    readers.push(() => i);
  }
  return readers.map((read) => read());
}

function repeat(times: i32, action: () => void): void {
  for (let i: i32 = 0; i < times; i++) action();
}

export function case_assigned_by_a_callback(): i32[] {
  const seen: i32[] = [];
  for (let i: i32 = 0; i < 10; i++) {
    repeat(2, () => {
      i += 1;
    });
    seen.push(i);
  }
  return seen;
}

export function case_assigned_by_a_local_function(): i32[] {
  const seen: i32[] = [];
  for (let i: i32 = 0; i < 9; i++) {
    const skip = (count: i32): void => {
      i += count;
    };
    seen.push(i);
    if (i % 2 === 0) skip(2);
    seen.push(i);
  }
  return seen;
}

export function case_assigned_by_a_callback_before_the_capture(): i32[] {
  const readers: (() => i32)[] = [];
  for (let i: i32 = 0; i < 6; i++) {
    repeat(1, () => {
      i += 1;
    });
    readers.push(() => i * 10);
  }
  return readers.map((read) => read());
}
