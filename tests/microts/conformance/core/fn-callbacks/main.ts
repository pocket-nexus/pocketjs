import { f64, type i32 } from "@pocketjs/framework/solid/std";

const apply = (value: i32, step: (value: i32) => i32): i32 => step(value);

export function case_several_lambdas_at_one_parameter(): i32[] {
  const offset: i32 = 100;
  return [apply(5, (n) => n + 1), apply(5, (n) => n * n), apply(5, (n) => n + offset)];
}

const negate = (n: i32): i32 => -n;

function half(n: i32): i32 {
  return n >> 1;
}

export function case_function_references(): i32[] {
  return [apply(8, negate), apply(8, half)];
}

function repeat(times: i32, action: (index: i32) => void): void {
  for (let i: i32 = 0; i < times; i++) action(i);
}

export function case_callback_pushes_to_a_local(): i32[] {
  const seen: i32[] = [];
  repeat(4, (index) => {
    seen.push(index * 2);
  });
  return seen;
}

export function case_callback_updates_a_local(): i32 {
  let total: i32 = 0;
  repeat(5, (index) => {
    total += index;
  });
  return total;
}

function twice(step: (value: i32) => i32): (value: i32) => i32 {
  return (value) => step(step(value));
}

export function case_callback_passed_on(): i32 {
  return apply(3, twice((n) => n * 10));
}

export function case_chosen_at_run_time(): i32[] {
  const pick = (name: string): ((a: i32, b: i32) => i32) => {
    if (name === "add") return (a, b) => a + b;
    if (name === "subtract") return (a, b) => a - b;
    return (a) => a;
  };
  return [pick("add")(7, 2), pick("subtract")(7, 2), pick("none")(7, 2)];
}

function integrate(f: (x: f64) => f64, from: f64, to: f64, steps: i32): f64 {
  const width: f64 = (to - from) / f64(steps);
  let sum: f64 = 0;
  for (let i: i32 = 0; i < steps; i++) sum += f(from + (f64(i) + 0.5) * width);
  return sum * width;
}

export function case_float_callback(): f64 {
  return integrate((x) => x * x + 1, 0, 2, 4);
}

export function case_fewer_parameters_than_the_type(): i32 {
  let calls: i32 = 0;
  repeat(3, () => {
    calls += 1;
  });
  return calls;
}

export function case_optional_callback(): string[] {
  const finish = (name: string, done?: (name: string) => string): string => done?.(name) ?? "no callback";
  return [finish("a", (name) => `${name} done`), finish("b")];
}

export function case_predicate_parameter(): i32[] {
  const count = (values: readonly i32[], test: (value: i32) => boolean): i32 => {
    let found: i32 = 0;
    for (const value of values) if (test(value)) found++;
    return found;
  };
  const limit: i32 = 3;
  return [count([1, 2, 3, 4], (value) => value > limit), count([1, 2, 3, 4], (value) => value % 2 === 1)];
}
