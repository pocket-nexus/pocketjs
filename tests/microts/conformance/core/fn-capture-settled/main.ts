// A stored closure may capture a variable whose last assignment is before the closure is made.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_assigned_before(): i32 {
  const readers: (() => i32)[] = [];
  let value: i32 = 1;
  value = 20;
  value += 1;
  readers.push(() => value);
  return readers[0]!();
}

export function case_assigned_in_branches(): string[] {
  const greeter = (formal: boolean): ((name: string) => string) => {
    let greeting = "hi";
    if (formal) greeting = "good day";
    return (name) => `${greeting} ${name}`;
  };
  const polite = greeter(true);
  const short = greeter(false);
  return [polite("ada"), short("bob")];
}

export function case_assigned_in_a_loop_before(): i32[] {
  const summer = (values: readonly i32[]): (() => i32) => {
    let sum: i32 = 0;
    for (const value of values) sum += value;
    return () => sum;
  };
  const first = summer([1, 2, 3]);
  const second = summer([]);
  return [first(), second()];
}

export function case_initialised_later(): string {
  const readers: (() => string)[] = [];
  let label: string;
  label = "late";
  readers.push(() => label);
  return readers[0]!();
}

export function case_array_built_before(): i32[] {
  const squares: i32[] = [];
  for (let i: i32 = 0; i < 4; i++) squares.push(i * i);
  const lookups: ((i: i32) => i32)[] = [(i) => squares[i] ?? -1];
  const lookup = lookups[0]!;
  return [lookup(3), lookup(4)];
}

export function case_one_variable_per_call(): i32[] {
  const makers: (() => i32)[] = [];
  const add = (start: i32): void => {
    let value = start;
    value *= 2;
    makers.push(() => value);
  };
  add(1);
  add(2);
  return makers.map((make) => make());
}

export function case_variable_of_a_loop_body(): i32[] {
  const readers: (() => i32)[] = [];
  for (const start of [1, 2, 3]) {
    let value = start;
    if (start === 2) value = 20;
    readers.push(() => value);
  }
  return readers.map((read) => read());
}
