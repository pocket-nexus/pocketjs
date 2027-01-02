// The four places a closure can go: a direct call, an argument, a field and a result.
import type { i32 } from "@pocketjs/framework/solid/std";

export function case_called_directly(): i32 {
  const base: i32 = 10;
  const add = (n: i32): i32 => n + base;
  return add(1) * add(2);
}

const applyTwice = (value: i32, step: (value: i32) => i32): i32 => step(step(value));

export function case_passed_to_a_function(): i32[] {
  const factor: i32 = 3;
  const triple = (n: i32): i32 => n * factor;
  return [applyTwice(2, triple), applyTwice(2, (n) => n - factor)];
}

interface Task {
  name: string;
  run: (input: i32) => i32;
}

export function case_stored_in_a_field(): i32[] {
  const offset: i32 = 100;
  const task: Task = { name: "shift", run: (input) => input + offset };
  const first = task.run(1);
  const second = task.run(first);
  return [first, second];
}

export function case_stored_then_called_by_another_function(): string[] {
  const execute = (tasks: readonly Task[], input: i32): string[] => tasks.map((task) => `${task.name}=${task.run(input)}`);
  const weights: i32[] = [2, 5];
  const tasks: Task[] = weights.map((weight) => ({ name: `w${weight}`, run: (input) => input * weight }));
  return execute(tasks, 7);
}

function scaler(factor: i32): (n: i32) => i32 {
  const doubled = factor * 2;
  return (n) => n * doubled;
}

export function case_returned(): i32[] {
  const small = scaler(1);
  const large = scaler(50);
  return [small(3), large(3), small(4)];
}

export function case_same_closure_in_two_places(): i32[] {
  const limit: i32 = 5;
  const clip = (n: i32): i32 => (n > limit ? limit : n);
  const task: Task = { name: "clip", run: clip };
  return [clip(9), task.run(3), applyTwice(8, clip)];
}
