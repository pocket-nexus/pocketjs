// Rest parameters of a tuple type, and spreads in calls.
import type { i32 } from "@pocketjs/framework/solid/std";

const f = (...args: [i32, string]): string => `${args[0]}${args[1]}`;

export function case_tuple_rest(): string {
  return f(1, "a");
}

const g = (x: i32, ...[a, b]: [i32, i32]): i32 => x * 100 + a * 10 + b;

export function case_tuple_rest_pattern(): i32 {
  return g(1, 2, 3);
}

export function case_spread_tuple(): string {
  const t: [i32, string] = [4, "z"];
  return f(...t);
}

export function case_spread_const(): i32 {
  const t = [2, 3] as const;
  return g(1, ...t);
}

const sum = (first: i32, ...rest: i32[]): i32 => rest.reduce((a, b) => a + b, first);

export function case_spread_mixed(): i32 {
  const xs: i32[] = [1, 2];
  return sum(10, ...xs, 5, ...xs);
}

export function case_spread_first_tuple(): i32 {
  const t: [i32, i32] = [1, 2];
  return sum(...t, 3);
}

const order: string[] = [];
const say = (s: string, n: i32): i32 => { order.push(s); return n; };

export function case_spread_order(): string {
  const r = sum(say("a", 1), ...[say("b", 2), say("c", 3)], say("d", 4));
  return order.join("") + r;
}

const make = (): [i32, string] => [say("m", 7), "t"];

export function case_spread_call(): string {
  return f(...make());
}

type Args = [name: string, n: i32];

const h = (...[name, n]: Args): string => name.repeat(n);

export function case_named_tuple(): string {
  return h("ab", 2);
}

const cb = (fn: (...a: [i32, i32]) => i32): i32 => fn(3, 4);

export function case_callback_tuple_rest(): i32 {
  return cb((a, b) => a * b);
}

export function case_empty_spread(): i32 {
  const xs: i32[] = [];
  return sum(1, ...xs);
}
