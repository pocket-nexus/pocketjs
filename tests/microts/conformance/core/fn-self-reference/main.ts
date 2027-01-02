// A callback calls the function its own registration returns. It runs after the variable has its value.
import type { i32 } from "@pocketjs/framework/solid/std";

const hooks: (() => void)[] = [];
let ticks: i32 = 0;

const onTick = (hook: () => void): (() => void) => {
  hooks.push(hook);
  return () => {
    ticks += 100;
  };
};

const stop = onTick(() => {
  ticks++;
  if (ticks > 1) stop();
});

export function case_module(): i32 {
  hooks[0]!();
  hooks[0]!();
  return ticks;
}

// A recursion no call ends. The compiler ends for it; the function is not called.
const memo: i32[] = [0, 1];

export function endless(n: i32): i32 {
  const before = endless(n - 1);
  memo[n] = before;
  return before;
}

export function case_not_called(): i32 {
  return memo.length;
}
