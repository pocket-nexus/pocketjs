import type { i32 } from "@pocketjs/framework/solid/std";
import { isEven } from "./even.ts";

export const isOdd = (n: i32): boolean => (n === 0 ? false : isEven(n - 1));
