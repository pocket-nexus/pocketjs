import type { i32 } from "@pocketjs/framework/solid/std";
import { rightLevel, rightOrder } from "./right.ts";
import { leftLevel, leftOrder } from "./left.ts";
import { mark, trace } from "./trace.ts";

const mainOrder: i32 = mark("main");
const squares: i32[] = [];
for (let i: i32 = 0; i < 4; i++) squares.push(i * i);

let total: i32 = 0;
if (squares.length > 2) {
  total = squares.reduce((sum, value) => sum + value, 0);
}
const derived: i32 = total + later(1);

function later(n: i32): i32 {
  return n + 100;
}

export function case_modules_in_import_order(): string[] {
  return trace;
}

export function case_values_from_initialisers(): i32[] {
  return [leftOrder, rightOrder, mainOrder];
}

export function case_values_through_modules(): i32[] {
  return [leftLevel, rightLevel];
}

export function case_statements_at_module_level(): i32[] {
  return [...squares, total];
}

export function case_hoisted_function_in_initialiser(): i32 {
  return derived;
}
