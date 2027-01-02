// Two closures of one array assign the variable, which is one diagnostic.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_two_writers(): i32[] {
  let level: i32 = 0;
  const steps: (() => i32)[] = [];
  steps.push(() => {
    level += 1; // @error MT7010
    return level;
  });
  steps.push(() => {
    level *= 10;
    return level;
  });
  return steps.map((step) => step());
}
