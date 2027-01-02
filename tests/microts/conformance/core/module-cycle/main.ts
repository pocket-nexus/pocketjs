import { isEven } from "./even.ts";
import { isOdd } from "./odd.ts";

export function case_calls_through_the_cycle(): boolean[] {
  return [isEven(6), isEven(7), isOdd(7), isOdd(0)];
}
