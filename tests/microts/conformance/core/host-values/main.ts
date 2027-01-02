// Values that the host gives: each test holds for every value it can give.
import type { f32, f64, i32 } from "@pocketjs/framework/solid/std";

export function case_random_range(): boolean {
  let ok = true;
  for (let i: i32 = 0; i < 100; i++) { const x = Math.random(); if (x < 0 || x >= 1) ok = false; }
  return ok;
}

export function case_random_single(): boolean {
  const x: f32 = Math.random();
  return x >= 0 && x <= 1;
}

export function case_random_index(): boolean {
  const xs = ["a", "b", "c"];
  const x = xs[Math.floor(Math.random() * 3)];
  return x !== undefined;
}

export function case_random_unused(): i32 {
  Math.random();
  return 1;
}

export function case_random_once(): boolean {
  const x = Math.random();
  const a = x * 2;
  return a === x + x;
}

export function case_time_order(): boolean {
  const a = Date.now();
  const b: f64 = Date.now();
  return b >= a;
}
