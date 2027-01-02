// Each form of a default export, and names that an import changes.
import type { i32 } from "@pocketjs/framework/solid/std";

import twice from "./arrow.ts";
import Stack, { capacity } from "./class.ts";
import settings from "./object.ts";
import limit from "./number.ts";
import named, { named as again } from "./function.ts";
import { default as viaDefault } from "./function.ts";
import unnamed from "./unnamed.ts";
import * as tools from "./function.ts";

export function case_arrow(): i32 {
  return twice(4);
}

export function case_class(): i32 {
  const s = new Stack();
  s.push(3);
  s.push(4);
  return s.sum() * 10 + capacity;
}

export function case_object(): string {
  settings.level += 1;
  return `${settings.name} ${settings.level}`;
}

export function case_number(): i32 {
  return limit + 1;
}

export function case_function(): i32[] {
  return [named(1), again(2), viaDefault(3), tools.named(4), tools.step];
}

export function case_unnamed(): string {
  return unnamed("a");
}
