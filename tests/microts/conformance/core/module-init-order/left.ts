import type { i32 } from "@pocketjs/framework/solid/std";
import { level } from "./base.ts";
import { mark } from "./trace.ts";

export const leftOrder: i32 = mark("left");
export const leftLevel: i32 = level + 1;
