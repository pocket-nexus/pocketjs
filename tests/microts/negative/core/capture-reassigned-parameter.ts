// The captured variable is a parameter.
import type { i32 } from "@pocketjs/framework/solid/std";

function later(amount: i32, queue: (() => i32)[]): void {
  queue.push(() => amount); // @error MT7010
  amount += 1;
}

export function case_parameter_assigned_after_the_capture(): i32 {
  const queue: (() => i32)[] = [];
  later(2, queue);
  return queue[0]!();
}
