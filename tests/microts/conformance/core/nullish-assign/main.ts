// `a ??= b` evaluates and assigns `b` when `a` is absent.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Options {
  retries?: i32;
  name?: string;
  tags?: string[];
}

export function case_local(): (string | undefined)[] {
  let first: string | undefined;
  let second: string | undefined = "";
  first ??= "set";
  second ??= "unused";
  return [first, second];
}

export function case_field(): Options[] {
  const complete = (options: Options): void => {
    options.retries ??= 3;
    options.name ??= "anonymous";
  };
  const bare: Options = {};
  const zero: Options = { retries: 0, name: "" };
  complete(bare);
  complete(zero);
  return [bare, zero];
}

export function case_array_field(): Options {
  const options: Options = {};
  for (const tag of ["a", "b"]) {
    options.tags ??= [];
    options.tags.push(tag);
  }
  return options;
}

export function case_element(): i32[] {
  const totals: i32[] = [5];
  totals[0] ??= 100;
  totals[1] ??= 200;
  return totals;
}

export function case_element_of_optionals(): (string | undefined)[] {
  const slots: (string | undefined)[] = ["a", undefined, undefined];
  slots[1] ??= "b";
  return slots;
}

export function case_right_side_runs_when_absent(): i32[] {
  let calls: i32 = 0;
  const make = (): i32 => {
    calls += 1;
    return calls * 10;
  };
  let a: i32 | undefined = undefined;
  a ??= make();
  a ??= make();
  return [a, calls];
}

export function case_value_of_the_expression(): i32[] {
  const options: Options = {};
  const first = (options.retries ??= 4);
  const second = (options.retries ??= 9);
  return [first, second];
}

export let cached: string | undefined = undefined;
export const probes = ["cached"];

export function case_module_cache(): string {
  cached ??= "computed";
  return cached;
}

export function case_module_cache_again(): string {
  cached ??= "ignored";
  return cached;
}
