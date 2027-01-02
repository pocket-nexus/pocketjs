import type { i32 } from "@pocketjs/framework/solid/std";

export let visitors: string[] = [];
export let last = "";

export function visit(name: string): i32 {
  visitors.push(name);
  last = name;
  return count(visitors);
}

export function count<T>(values: T[]): i32 {
  return values.length;
}

export function onVisit(listener: (name: string) => void): void {
  for (const visitor of visitors) listener(visitor);
}
