import type { i32 } from "@pocketjs/framework/solid/std";

export let count: i32 = 0;
export const history: string[] = [];
let step: i32 = 1;

export function increment(): i32 {
  count += step;
  history.push(`+${step}`);
  return count;
}

export function setStep(value: i32): void {
  step = value;
}

export function reset(): void {
  count = 0;
  history.push("reset");
}
