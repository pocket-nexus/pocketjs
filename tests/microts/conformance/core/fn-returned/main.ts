import type { f64, i32 } from "@pocketjs/framework/solid/std";

const adder = (amount: i32): ((value: i32) => i32) => (value) => value + amount;

export function case_adder(): i32[] {
  const addOne = adder(1);
  const addTen = adder(10);
  return [addOne(5), addTen(5), addOne(addTen(0))];
}

export function case_called_at_once(): i32 {
  return adder(3)(4);
}

interface Row {
  name: string;
  size: i32;
}

const by = (direction: i32): ((a: Row, b: Row) => i32) => (a, b) => (a.size - b.size) * direction;

export function case_comparator(): string[] {
  const rows: Row[] = [
    { name: "b", size: 2 },
    { name: "c", size: 3 },
    { name: "a", size: 1 },
  ];
  const up = rows.toSorted(by(1)).map((row) => row.name);
  const down = rows.toSorted(by(-1)).map((row) => row.name);
  return [...up, ...down];
}

const formatter = (prefix: string, suffix: string): ((value: f64) => string) => (value) => `${prefix}${value}${suffix}`;

export function case_formatter(): string[] {
  const price = formatter("$", "");
  const percent = formatter("", "%");
  return [price(2.5), percent(40), price(1)];
}

export function case_captures_an_array(): boolean[] {
  const allowed = (names: readonly string[]): ((name: string) => boolean) => (name) => names.includes(name);
  const isAdmin = allowed(["root", "ada"]);
  return [isAdmin("ada"), isAdmin("bob")];
}

export function case_composed(): i32 {
  const compose = (f: (n: i32) => i32, g: (n: i32) => i32): ((n: i32) => i32) => (n) => f(g(n));
  const step = compose(adder(1), (n) => n * 2);
  return step(20);
}

export function case_two_levels(): i32 {
  const curried = (a: i32) => (b: i32) => (c: i32): i32 => a * 100 + b * 10 + c;
  return curried(1)(2)(3);
}

export function case_variable_holds_different_closures(): i32[] {
  const out: i32[] = [];
  let step: (value: i32) => i32 = adder(1);
  out.push(step(1));
  step = adder(50);
  out.push(step(1));
  step = (value) => value * value;
  out.push(step(9));
  return out;
}

export function case_capture_is_computed_once(): i32[] {
  let computed: i32 = 0;
  const expensive = (n: i32): i32 => {
    computed += 1;
    return n * n;
  };
  const base = expensive(6);
  const shifted = (value: i32): i32 => value + base;
  return [shifted(1), shifted(2), computed];
}
