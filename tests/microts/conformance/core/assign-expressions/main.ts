import type { i32 } from "@pocketjs/framework/solid/std";

interface Counter {
  hits: i32;
  misses: i32[];
}

export function case_postfix_value(): i32[] {
  let i: i32 = 5;
  const a = i++;
  const b = i--;
  return [a, b, i];
}

export function case_prefix_value(): i32[] {
  let i: i32 = 5;
  const a = ++i;
  const b = --i;
  return [a, b, i];
}

export function case_postfix_index(): i32[] {
  const source: i32[] = [7, 8, 9];
  let at: i32 = 0;
  const first = source[at++] ?? 0;
  const second = source[at++] ?? 0;
  return [first, second, at];
}

export function case_postfix_index_write(): i32[] {
  const target: i32[] = [0, 0, 0];
  let at: i32 = 0;
  target[at++] = 4;
  target[at++] = 5;
  return [...target, at];
}

export function case_chained(): i32[] {
  let a: i32 = 0;
  let b: i32 = 0;
  let c: i32 = 1;
  a = b = c = 6;
  return [a, b, c];
}

export function case_value_of_assignment(): i32 {
  let total: i32 = 1;
  const result = (total += 4) * 2;
  return result + total;
}

export function case_logical_assignment(): string[] {
  let name = "";
  let ready = true;
  let hidden = false;
  name ||= "fallback";
  ready &&= name.length > 100;
  hidden ||= name === "fallback";
  return [name, `${ready}`, `${hidden}`];
}

export function case_logical_assignment_short_circuit(): i32 {
  let calls: i32 = 0;
  const next = (): boolean => {
    calls += 1;
    return true;
  };
  let a = true;
  let b = false;
  a ||= next();
  b &&= next();
  b ||= next();
  return a && b ? calls : -1;
}

export function case_evaluation_order(): string {
  const trace: string[] = [];
  const value = (name: string, n: i32): i32 => {
    trace.push(name);
    return n;
  };
  const sum = value("a", 1) + value("b", 2) * value("c", 3);
  trace.push(`${sum}`);
  return trace.join("");
}

export function case_field_and_element_updates(): i32[] {
  const counter: Counter = { hits: 1, misses: [0, 0] };
  counter.hits++;
  counter.hits *= 10;
  counter.misses[1]! += 3;
  counter.misses[1]!--;
  return [counter.hits, ...counter.misses];
}

export function case_index_evaluated_once(): i32[] {
  const values: i32[] = [1, 2, 3];
  let calls: i32 = 0;
  const at = (): i32 => {
    calls += 1;
    return 1;
  };
  values[at()]! += 10;
  return [...values, calls];
}
