// `throw` ends the function that was called; state written before it stays.
import type { i32 } from "@pocketjs/framework/solid/std";

export let count: i32 = 0;
export const probes = ["count"];

export function case_trap_throw(): i32 {
  count += 1;
  throw new Error("first");
}

export function case_state_after_a_trap(): i32 {
  return count;
}

export function case_trap_in_a_branch(): string {
  const text: string = `count ${count}`;
  if (count === 1) {
    count = 10;
    throw new Error(`stop at ${text}`);
  }
  return text;
}

export function case_branch_not_taken(): string {
  if (count !== 10) throw new Error("not reached");
  return "ok";
}

export function case_trap_in_a_loop(): void {
  for (let i: i32 = 0; i < 10; i++) {
    if (i === 3) throw new Error("third");
    console.log("round", i);
    count += 1;
  }
}

export function case_trap_in_a_switch(): string {
  switch (count) {
    case 10:
      return "unchanged";
    default:
      throw new Error("default");
  }
}
