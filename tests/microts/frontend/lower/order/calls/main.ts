// The order in which a call evaluates its receiver, its arguments and a spread tuple.
import type { i32 } from "@pocketjs/framework/solid/std";

let trace = "";

function at(name: string, value: i32): i32 {
  trace += name;
  return value;
}

function pair(name: string, a: i32, b: string): [i32, string] {
  trace += name;
  return [a, b];
}

function taken(): string {
  const all = trace;
  trace = "";
  return all;
}

function four(a: i32, b: i32, c: string, d: i32): string {
  return `${a},${b},${c},${d}`;
}

function rest(a: i32, b: string, ...more: i32[]): string {
  return `${a},${b},${more.join("+")}`;
}

function same<T>(first: T, second: i32, third: string, fourth: T): T[] {
  return second > 0 && third !== "" ? [first, fourth] : [];
}

class Counter {
  count: i32 = 0;

  add(n: i32, by: string): this {
    this.count += n;
    trace += by;
    return this;
  }
}

function counter(name: string): Counter {
  trace += name;
  return new Counter();
}

export function case_arguments(): string {
  return `${four(at("a", 1), at("b", 2), "c", at("d", 4))} ${taken()}`;
}

export function case_spread_tuple_between(): string {
  return `${four(at("a", 1), ...pair("b", 2, "x"), at("c", 3))} ${taken()}`;
}

export function case_two_spread_tuples(): string {
  return `${rest(...pair("a", 1, "x"), ...[at("b", 2), at("c", 3)], at("d", 4))} ${taken()}`;
}

export function case_argument_is_read_before_the_spread(): string {
  let n: i32 = 1;
  const change = (): [i32, string] => {
    n = 50;
    return [2, "x"];
  };
  return four(n, ...change(), n);
}

export function case_generic_spread(): string {
  return `${same(at("a", 1), ...pair("b", 2, "x"), at("c", 3)).join()} ${taken()}`;
}

export function case_receiver_first(): string {
  const count = counter("a").add(...pair("b", 2, "c")).add(at("d", 3), "e").count;
  return `${count} ${taken()}`;
}

export function case_push_of_a_spread_call(): i32[] {
  const list: i32[] = [1];
  const more = (): i32[] => {
    list.push(2);
    return [3, 4];
  };
  const length = list.push(at("a", 0), ...more());
  taken();
  return [length, ...list];
}

export function case_push_finds_the_array_first(): string {
  const box: { list: i32[] } = { list: [1] };
  const first = box.list;
  const replace = (): i32 => {
    box.list = [9];
    return 2;
  };
  const length = box.list.push(replace(), 3);
  return `${length} ${first.join()} ${box.list.join()}`;
}

export function case_key_of_a_call(): string {
  const table = { a: 1 as i32, b: 2 as i32 };
  const entry = (name: string): { readonly key: "b" } => {
    trace += name;
    return { key: "b" };
  };
  const found = table[entry("k").key];
  return `${found} ${taken()}`;
}

export function case_callee_is_read_before_the_arguments(): i32 {
  let run = (x: i32, _: string): i32 => x;
  const change = (): [i32, string] => {
    run = (x) => x * 100;
    return [7, ""];
  };
  return run(...change());
}

export function case_template(): string {
  return `${at("a", 1)}${at("b", 2)}${taken()}`;
}

export function case_length_of_a_tuple_call(): string {
  const length = pair("a", 1, "x").length;
  return `${length} ${taken()}`;
}
