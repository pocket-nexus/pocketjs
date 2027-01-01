import type { i32 } from "@pocketjs/framework/solid/std";

export function case_push(): i32[] {
  const values: i32[] = [];
  values.push(3);
  values.push(1);
  values.push(3);
  return values;
}

export function case_pop(): (i32 | undefined)[] {
  const values: i32[] = [1, 2];
  return [values.pop(), values.pop(), values.pop()];
}

export function case_shift(): (i32 | undefined)[] {
  const values: i32[] = [1, 2];
  const first = values.shift();
  const second = values.shift();
  const third = values.shift();
  return [first, second, third, values.length];
}

export function case_unshift(): i32[] {
  const values: i32[] = [3];
  values.unshift(2);
  values.unshift(1);
  return values;
}

export function case_stack(): string {
  const stack: string[] = [];
  stack.push("a");
  stack.push("b");
  const top = stack.pop() ?? "";
  stack.push("c");
  return `${top} ${stack.join("")}`;
}

export function case_queue(): string[] {
  const queue: string[] = ["a", "b"];
  const served: string[] = [];
  while (queue.length > 0) {
    const next = queue.shift()!;
    served.push(next);
    if (next === "a") queue.push("a2");
  }
  return served;
}

export function case_pop_in_expression(): i32 {
  const values: i32[] = [4, 5];
  return (values.pop() ?? 0) * 10 + (values.pop() ?? 0);
}

export function case_strings(): string[] {
  const words: string[] = ["b"];
  words.unshift("a");
  words.push("c");
  words.shift();
  return words;
}

export function case_push_own_element(): i32[] {
  const values: i32[] = [1, 2];
  values.push(values[0]!);
  values.push(values.length);
  return values;
}
