// `throw` in a function ends every function that is waiting for its result.
import type { i32 } from "@pocketjs/framework/solid/std";

export let depth: i32 = 0;
export const probes = ["depth"];

function requirePositive(value: i32): i32 {
  if (value <= 0) throw new Error(`not positive: ${value}`);
  return value;
}

const half = (value: i32): i32 => requirePositive(value) >> 1;

export function case_returns(): i32 {
  return half(8) + half(6);
}

export function case_trap_two_calls_down(): i32 {
  const sum = half(4) + half(0);
  depth = 100;
  return sum;
}

function descend(level: i32): i32 {
  depth = level;
  if (level === 5) throw new Error("bottom");
  return descend(level + 1) + 1;
}

export function case_trap_in_recursion(): i32 {
  return descend(0);
}

export function case_depth_after_the_trap(): i32 {
  return depth;
}

function fail(message: string): never {
  throw new Error(message);
}

export function case_trap_in_a_never_function(): i32 {
  const found: i32 | undefined = depth > 100 ? depth : undefined;
  return found ?? fail("missing");
}

export function case_trap_in_an_argument(): i32 {
  const log = (text: string): i32 => {
    console.log(text);
    return 1;
  };
  const add = (a: i32, b: i32, c: i32): i32 => a + b + c;
  return add(log("before"), requirePositive(-1), log("after"));
}

class Account {
  balance: i32 = 5;

  withdraw(amount: i32): void {
    if (amount > this.balance) throw new Error("balance too low");
    this.balance -= amount;
  }
}

export function case_trap_in_a_method(): i32 {
  const account = new Account();
  account.withdraw(3);
  account.withdraw(3);
  return account.balance;
}
