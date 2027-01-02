// Statements of a module run once, in order; functions made there keep the variables around them.
import type { i32 } from "@pocketjs/framework/solid/std";

const steps: string[] = [];
const makers: (() => i32)[] = [];

for (let i: i32 = 0; i < 3; i++) {
  if (i === 1) continue;
  const k = i * 2;
  makers.push(() => k + 1);
  steps.push(`l${i}`);
}

for (const x of [5, 6] as i32[]) makers.push(() => x);
for (const word of ["p", "q"]) steps.push(word);

let level: i32 = 0;

{
  const inner: i32 = 7;
  const raise = (): i32 => (level += inner);
  raise();
  makers.push(() => inner);
}

if (steps.length > 2) { steps.push("if"); } else { steps.push("else"); }

switch (steps.length) { case 0: steps.push("zero"); break; default: steps.push("many"); }

const [first, second = "none"] = steps;
const { length } = steps;
const table: i32[] = [];

while (table.length < 3) table.push(table.length * level);

function late(): i32 {
  return hidden + level;
}

const hidden: i32 = 40;
const total = late();
let counter: i32 = 0;
export const next = (): i32 => ++counter;
export let visible: i32 = 3;

export function case_steps(): string[] {
  return steps;
}

export function case_makers(): i32[] {
  return makers.map((f) => f());
}

export function case_block(): i32 {
  return level;
}

export function case_pattern(): string {
  return `${first} ${second} ${length}`;
}

export function case_table(): i32[] {
  return table;
}

export function case_used_late(): i32 {
  return total;
}

export function case_exported_function(): i32 {
  return next() * 10 + next();
}

export function case_exported_variable(): i32 {
  visible += 1;
  return visible;
}
