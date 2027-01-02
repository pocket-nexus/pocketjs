// A function gives an error back instead of throwing it.
import type { i32 } from "@pocketjs/framework/solid/std";

const check = (n: i32): string => {
  const problem = new Error(`bad ${n}`); // @error MT2001 "Error"
  return problem.message;
};

export function case_check(): string {
  return check(3);
}
