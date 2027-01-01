import type { i32 } from "@pocketjs/framework/solid/std";

export function case_ascending(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0; i < 5; i++) out.push(i * i);
  return out;
}

export function case_descending(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 4; i >= 0; i--) out.push(i);
  return out;
}

export function case_step(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 1; i < 100; i *= 3) out.push(i);
  return out;
}

export function case_untyped_counter(): i32 {
  let sum: i32 = 0;
  for (let i = 0; i < 4; i++) sum += i;
  return sum;
}

export function case_continue_runs_the_step(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0; i < 8; i++) {
    if (i % 3 === 0) continue;
    out.push(i);
  }
  return out;
}

export function case_break(): i32 {
  let last: i32 = -1;
  for (let i: i32 = 0; i < 100; i++) {
    if (i > 6) break;
    last = i;
  }
  return last;
}

export function case_body_changes_the_counter(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0; i < 10; i++) {
    out.push(i);
    if (i % 4 === 1) i += 2;
  }
  return out;
}

export function case_bound_is_reevaluated(): i32 {
  const items: i32[] = [1, 2, 3];
  let rounds: i32 = 0;
  for (let i: i32 = 0; i < items.length; i++) {
    if (items.length < 6) items.push(i);
    rounds++;
  }
  return rounds;
}

export function case_two_counters(): i32[] {
  const out: i32[] = [];
  for (let i: i32 = 0, j: i32 = 10; i < j; i++, j -= 2) out.push(i * 100 + j);
  return out;
}

export function case_empty_header(): i32 {
  let i: i32 = 0;
  for (;;) {
    i++;
    if (i === 12) break;
  }
  return i;
}

export function case_counter_outside(): i32 {
  let i: i32 = 0;
  for (; i < 9; i += 2);
  return i;
}

export function case_nested(): string[] {
  const out: string[] = [];
  for (let row: i32 = 0; row < 3; row++) {
    let line = "";
    for (let column: i32 = 0; column <= row; column++) line += "*";
    out.push(line);
  }
  return out;
}

export function case_return_inside_nested(): string {
  for (let a: i32 = 1; a < 20; a++) {
    for (let b: i32 = a; b < 20; b++) {
      const c: i32 = 41 - a - b;
      if (a * a + b * b === c * c) return `${a} ${b} ${c}`;
    }
  }
  return "none";
}
