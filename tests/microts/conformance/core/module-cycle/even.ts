import type { i32 } from "@pocketjs/framework/solid/std";
import { isOdd } from "./odd.ts";

export const isEven = (n: i32): boolean => (n === 0 ? true : isOdd(n - 1));
