// Writes after `return` and `continue`.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Task {
  due: i32;
  every: i32;
}

const tasks: Task[] = [{ due: 1, every: 2 }];

export function case_after_continue(): i32 {
  for (const task of tasks) {
    continue;
    task.due += task.every;
  }
  return tasks[0]!.due;
}

export function case_after_return(): i32 {
  const task = tasks[0]!;
  const before = task.due;
  return before;
  task.due = 5;
}
