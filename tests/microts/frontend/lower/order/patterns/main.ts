// The order in which a pattern evaluates its source, its defaults and its targets.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Options {
  a?: i32;
  b?: i32;
  rest?: i32[];
}

let trace = "";

function at(name: string, value: i32): i32 {
  trace += name;
  return value;
}

function options(name: string, value: Options): Options {
  trace += name;
  return value;
}

function taken(): string {
  const all = trace;
  trace = "";
  return all;
}

export function case_defaults(): string {
  const { a = at("x", 1), b = at("y", 2) } = options("s", { b: 5 });
  const [c = at("z", 3), d = at("w", 4)]: i32[] = [9];
  return `${taken()} ${a} ${b} ${c} ${d}`;
}

export function case_default_uses_an_earlier_name(): i32[] {
  const { a = 4, b = a + 1 }: Options = {};
  return [a, b];
}

export function case_swap(): i32[] {
  let a: i32 = 1;
  let b: i32 = 2;
  let c: i32 = 3;
  [a, b, c] = [c, a, b];
  const list: i32[] = [1, 2, 3];
  [list[0], list[2]] = [list[2]!, list[0]!];
  return [a, b, c, ...list];
}

export function case_targets_of_the_source(): i32[] {
  const point = { x: 1 as i32, y: 2 as i32 };
  ({ x: point.y, y: point.x } = point);
  return [point.x, point.y];
}

export function case_value_of_the_assignment(): i32[] {
  let a: i32 = 0;
  let b: i32 = 0;
  const all = ([a, b] = [at("a", 4), at("b", 5)]);
  const same = ({ a } = { a: at("c", 6) });
  return [a, b, ...all, same.a, taken().length];
}

export function case_comma_drops_a_pattern(): i32 {
  let a: i32 = 0;
  const last = (([a] = [at("a", 3)]), a + 1);
  for ([a] = [at("b", 1)]; a < 3; [a] = [a + 1]);
  return last + a;
}

export function case_parameters(): string {
  const f = ({ a = at("a", 1), b = at("b", 2) }: Options = options("o", {}), [c = at("c", 3)]: i32[] = []): i32 => a * 100 + b * 10 + c;
  return `${f()} ${f({ a: 7 })} ${f({}, [8])} ${taken()}`;
}
