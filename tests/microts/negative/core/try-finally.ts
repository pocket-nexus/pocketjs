// A finally block has no native form either.
import type { i32 } from "@pocketjs/framework/solid/std";

export const log: string[] = [];

const guarded = (action: () => void): void => {
  try { // @error MT2001 "try"
    action();
  } finally {
    log.push("done");
  }
};

export function case_finally_in_a_helper(): i32 {
  guarded(() => {
    log.push("run");
  });
  return log.length;
}
