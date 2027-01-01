// A recursive function passes itself a new callback that calls the one it got. The number of
// callbacks inside each other depends on the input.
import type { i32 } from "@pocketjs/framework/solid/std";

function climb(steps: i32, top: () => i32): i32 {
  if (steps === 0) return top();
  return climb(steps - 1, () => top() + 1);
}

export function case_one_for_each_step(): i32[] {
  return [climb(0, () => 10), climb(1, () => 10), climb(6, () => 10)];
}

export function case_captured_variable(): i32 {
  const base: i32 = 100;
  return climb(3, () => base) + climb(2, () => base * 2);
}

function sumThen(values: readonly i32[], index: i32, then: (sum: i32) => i32): i32 {
  if (index === values.length) return then(0);
  const value = values[index]!;
  return sumThen(values, index + 1, (rest) => then(rest + value));
}

export function case_continuation(): i32[] {
  return [sumThen([1, 2, 3], 0, (sum) => sum), sumThen([4, 5], 0, (sum) => sum * 10), sumThen([], 0, (sum) => sum - 1)];
}

function joinThen(names: readonly string[], index: i32, done: (text: string) => string): string {
  const name = names[index];
  if (name === undefined) return done("");
  return joinThen(names, index + 1, (rest) => `(${done(`${name}${rest}`)})`);
}

export function case_order_of_the_calls(): string {
  return joinThen(["a", "b", "c"], 0, (text) => `<${text}>`);
}

interface Tree {
  value: i32;
  left?: Tree;
  right?: Tree;
}

function sumTree(tree: Tree | undefined, then: (sum: i32) => i32): i32 {
  if (tree === undefined) return then(0);
  const { value, right } = tree;
  return sumTree(tree.left, (left) => sumTree(right, (rest) => then(left + value + rest)));
}

export function case_two_callbacks_in_each_other(): i32 {
  const tree: Tree = { value: 1, left: { value: 20, right: { value: 300 } }, right: { value: 4000 } };
  return sumTree(tree, (sum) => sum);
}

const nest = (times: i32, step: (value: i32) => i32): ((value: i32) => i32) =>
  times === 0 ? step : nest(times - 1, (value) => step(step(value)));

export function case_returned_function(): i32[] {
  const eight = nest(3, (value) => value + 1);
  const four = nest(2, (value) => value * 2);
  return [eight(0), eight(10), four(1)];
}

function even(left: i32, done: (trace: string) => string): string {
  if (left === 0) return done("end");
  return odd(left - 1, (trace) => done(`e${trace}`));
}

function odd(left: i32, done: (trace: string) => string): string {
  if (left === 0) return done("END");
  return even(left - 1, (trace) => done(`o${trace}`));
}

export function case_two_functions(): string[] {
  return [even(3, (trace) => trace), odd(2, (trace) => `${trace}!`)];
}
