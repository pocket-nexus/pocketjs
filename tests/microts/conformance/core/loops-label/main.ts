import type { i32 } from "@pocketjs/framework/solid/std";

export function case_break_outer(): string {
  let found = "none";
  outer: for (let a: i32 = 1; a < 10; a++) {
    for (let b: i32 = 1; b < 10; b++) {
      if (a * b === 42) {
        found = `${a}x${b}`;
        break outer;
      }
    }
  }
  return found;
}

export function case_continue_outer(): i32[] {
  const primes: i32[] = [];
  candidates: for (let n: i32 = 2; n < 20; n++) {
    for (const prime of primes) {
      if (n % prime === 0) continue candidates;
    }
    primes.push(n);
  }
  return primes;
}

export function case_continue_outer_runs_the_step(): i32[] {
  const out: i32[] = [];
  rows: for (let y: i32 = 0; y < 4; y++) {
    for (let x: i32 = 0; x < 4; x++) {
      if (x > y) continue rows;
      out.push(y * 10 + x);
    }
  }
  return out;
}

export function case_break_outer_from_switch(): i32 {
  const commands: string[] = ["add", "add", "stop", "add"];
  let total: i32 = 0;
  loop: for (const command of commands) {
    switch (command) {
      case "add":
        total += 1;
        break;
      case "stop":
        break loop;
    }
  }
  return total;
}

export function case_labeled_block(): string {
  let text = "start";
  const ready = false;
  check: {
    if (!ready) break check;
    text = "ready";
  }
  return `${text} end`;
}

export function case_labeled_while(): i32 {
  let i: i32 = 0;
  let sum: i32 = 0;
  outer: while (i < 5) {
    i++;
    let j: i32 = 0;
    while (true) {
      j++;
      if (j > i) continue outer;
      if (sum > 12) break outer;
      sum += j;
    }
  }
  return sum;
}

export function case_three_levels(): i32[] {
  let inner: i32 = 0;
  let middle: i32 = 0;
  a: for (let x: i32 = 0; x < 3; x++) {
    b: for (let y: i32 = 0; y < 3; y++) {
      for (let z: i32 = 0; z < 3; z++) {
        if (z === 2) continue b;
        if (y === 2) continue a;
        inner++;
      }
      middle++;
    }
  }
  return [inner, middle];
}
