import type { i32 } from "@pocketjs/framework/solid/std";
import { mark } from "./trace.ts";

export const baseOrder: i32 = mark("base");
export let level: i32 = 3;

level *= 2;
