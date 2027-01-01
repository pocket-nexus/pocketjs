import type { i32 } from "@pocketjs/framework/solid/std";

const limit: i32 = 2;

console.log("limit", limit);

export function case_log(): i32 {
  for (let i: i32 = 0; i < limit; i++) console.log("step", i, i % 2 === 0);
  return limit;
}

export function case_quotes(): void {
  console.log('a "quoted"\nline');
}
