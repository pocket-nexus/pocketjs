// A recursive function wraps its callback in another one, so it stores a callback that assigns a variable.
import type { i32 } from "@pocketjs/framework/solid/std";

function climb(steps: i32, top: () => i32): i32 {
  if (steps === 0) return top();
  return climb(steps - 1, () => top() + 1);
}

export function case_variable_is_read_after_the_call(): i32[] {
  let calls: i32 = 0;
  const height = climb(3, () => {
    calls += 1; // @error MT7010
    return 10;
  });
  return [height, calls];
}
