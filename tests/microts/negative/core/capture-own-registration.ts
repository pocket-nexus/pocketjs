// A stored closure names the local constant that gets the result of the call that stores it.
import type { i32 } from "@pocketjs/framework/solid/std";

const hooks: (() => void)[] = [];
let ticks: i32 = 0;

const onTick = (hook: () => void): (() => void) => {
  hooks.push(hook);
  return () => {
    ticks += 100;
  };
};

export function case_local(): i32 {
  const stop = onTick(() => { // @error MT7010 "`stop`"
    stop();
  });
  hooks[0]!();
  return ticks;
}
