// The type of a parameter is a call signature and a property.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Task {
  (): i32;
  label?: string;
}

const run = (task: Task): string => `${task.label ?? "none"}${task()}`; // @error MT1043

export function case_run(): string {
  return run(() => 3);
}
