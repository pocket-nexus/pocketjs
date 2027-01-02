// An operand has the value it had when its turn came, also when a later operand of the expression writes the place it
// was read from, or the object around that place.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Inner {
  a: i32;
  b: i32;
}

interface Counter {
  n: i32;
  total: i32;
  label: string;
  inner: Inner;
}

let on: boolean = true;
let off: boolean = false;
const counter: Counter = { n: 1, total: 2, label: "c", inner: { a: 3, b: 4 } };
const all: Counter[] = [
  { n: 1, total: 2, label: "x", inner: { a: 5, b: 6 } },
  { n: 3, total: 4, label: "y", inner: { a: 7, b: 8 } },
];

function toggle(): string {
  on = !on;
  off = !off;
  return "t";
}

function step(): i32 {
  counter.n += 10;
  counter.inner.a += 10;
  return counter.total;
}

function stepFirst(): i32 {
  const first = all[0]!;
  first.n += 100;
  first.inner.b += 100;
  return first.total;
}

export function case_compared_with_true(): string {
  return `${on === true} ${toggle()} ${on === true}`;
}

export function case_compared_with_false(): string {
  return `${on !== false} ${false === off} ${toggle()} ${on !== false} ${false === off}`;
}

export function case_negated_twice(): string {
  return `${!!on} ${toggle()} ${!!on}`;
}

export function case_compared_field(): string {
  const state = { on: true, n: 1 as i32 };
  const flip = (): i32 => {
    state.on = !state.on;
    state.n += 1;
    return state.n;
  };
  return `${state.on === true} ${flip()} ${state.on === true} ${flip()} ${!!state.on}`;
}

export function case_comparisons_in_array(): string {
  return [on === true, toggle() === "t", on === true].join();
}

// `name` is a second name of the module's object: a read through it comes before the call that writes the object.
export function case_scalar_through_name(): string {
  const name = counter;
  name.n += 1;
  name.label += "!";
  const n = name.n;
  return `${n} ${step()} ${n} ${counter.n} ${counter.label}`;
}

export function case_scalar_through_inner_name(): string {
  const inner = counter.inner;
  inner.a += 1;
  const a = inner.a;
  return `${a} ${step()} ${a} ${counter.inner.a} ${counter.inner.b}`;
}

export function case_scalar_through_element(): string {
  const item = all[0]!;
  item.n += 1;
  const n = item.n;
  return `${n} ${stepFirst()} ${n} ${all[0]!.n} ${all.length}`;
}

export function case_scalar_below_element(): string {
  const inner = all[0]!.inner;
  inner.b += 1;
  const b = inner.b;
  return `${b} ${stepFirst()} ${b} ${all[0]!.inner.b}`;
}

function readWritten(record: Counter): string {
  const inner = record.inner;
  inner.a += 1;
  const a = inner.a;
  return `${a} ${record.inner.a} ${record.n}`;
}

export function case_scalar_below_parameter(): string {
  return readWritten(counter);
}

export function case_scalar_of_loop_item(): i32 {
  let sum: i32 = 0;
  for (const item of all) {
    item.n += 1;
    const n = item.n;
    sum += n * all.length + item.total;
  }
  return sum;
}
