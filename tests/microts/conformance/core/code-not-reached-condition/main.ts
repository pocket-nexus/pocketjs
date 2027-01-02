// Code behind a condition that is built from `true` and `false`, and behind a call that does
// not return: it is checked and never runs, also where it declares a value of its own.
import type { i32 } from "@pocketjs/framework/solid/std";

let count: i32 = 1;

function id(n: i32): i32 {
  return n;
}

function fail(): never {
  throw new Error("not reached");
}

function isPositive(): boolean {
  return count > 0;
}

export function case_conditional(): i32 {
  return (false ? count++ : 4) * 10 + (true ? 5 : count++);
}

export function case_logical(): string {
  const both = false && count++ > 0;
  const either = true || count++ > 0;
  const nested = isPositive() && false ? count++ : 2;
  true || id(count++);
  false && id(count++);
  return `${both} ${either} ${nested} ${count}`;
}

function onlyBranch(): i32 {
  if (true) {
    return count;
  }
}

function otherBranch(): i32 {
  if (false) {
    count++;
  } else {
    return count + 1;
  }
}

function inLoop(): i32 {
  while (true) {
    if (true) return 7;
  }
}

function inClause(n: i32): i32 {
  switch (n) {
    case 1:
      if (true) return 5;
    default:
      return 6;
  }
}

export function case_returns_below_condition(): i32 {
  return onlyBranch() * 10000 + otherBranch() * 1000 + inLoop() * 100 + inClause(1) * 10 + inClause(2);
}

export function case_value_below_condition(): string {
  let text: string;
  if (true) text = "set";
  return text;
}

function firstRound(): i32 {
  for (let i: i32 = 3; ; id(i++)) {
    return i;
  }
}

function firstPass(): i32 {
  let i: i32 = 4;
  do {
    return i;
  } while (id(i++) > 0);
}

export function case_loops(): string {
  for (; false; id(count++)) count++;
  while (false) id(count++);
  let passes: i32 = 0;
  do {
    passes++;
    if (passes > 0) continue;
    passes = 9;
  } while (false);
  return `${firstRound()} ${firstPass()} ${passes} ${count}`;
}

export function case_behind_call(): i32 {
  return count > 0 ? 3 : id(fail()) + count++;
}

export function case_callback(): string {
  return [1, 2]
    .map((n: i32) => {
      if (true) {
        return n * 2;
      }
    })
    .join();
}
