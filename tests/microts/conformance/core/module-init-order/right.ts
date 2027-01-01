import type { i32 } from "@pocketjs/framework/solid/std";
import { leftLevel } from "./left.ts";
import { baseOrder, level } from "./base.ts";
import { mark } from "./trace.ts";

export const rightOrder: i32 = mark("right") * 10 + baseOrder;
export const rightLevel: i32 = leftLevel * level;
