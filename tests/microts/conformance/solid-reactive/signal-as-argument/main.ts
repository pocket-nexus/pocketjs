// Accessors and setters are values: functions receive, keep and return them.
import { createEffect, createMemo, createSignal } from "solid-js";
import type { Accessor, Setter } from "solid-js";
import type { i32 } from "@pocketjs/framework/solid/std";

const [a, setA] = createSignal<i32>(1);
const [b, setB] = createSignal<i32>(2);

const sumOf = (first: Accessor<i32>, second: Accessor<i32>): i32 => first() + second();
const addTo = (set: Setter<i32>, amount: i32): void => {
  set((value) => value + amount);
};

const total = createMemo(() => sumOf(a, b));
createEffect(() => console.log("total", total(), "both", [a, b].map((read) => read()).join("+")));

interface Field {
  read: Accessor<i32>;
  write: Setter<i32>;
}
const fields: Field[] = [
  { read: a, write: setA },
  { read: b, write: setB },
];

export function case_setter_argument(): i32 {
  addTo(setA, 10);
  return sumOf(a, a);
}

export function case_from_a_table(): i32 {
  fields[1]!.write(fields[0]!.read() * 2);
  return b();
}

export function case_every_field(): void {
  for (const field of fields) field.write(0);
}
