import type { i32 } from "@pocketjs/framework/solid/std";

export const trace: string[] = [];

export function mark(name: string): i32 {
  trace.push(name);
  console.log("init", name);
  return trace.length;
}
