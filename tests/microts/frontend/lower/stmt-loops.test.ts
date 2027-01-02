// Loops, labels and jumps.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("`while` and `do`", () => {
  const lowered = lowerSource(`export function f(on: boolean): void {
  while (on) { if (on) continue; break; }
  do g(); while (on);
}
function g(): void {}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: while (on#0) {
// CHECK-NEXT: if (on#0) {
// CHECK-NEXT: continue
// CHECK-NEXT: }
// CHECK-NEXT: break
// CHECK-NEXT: }
// CHECK-NEXT: do {
// CHECK-NEXT: g@{{[0-9]+}}()
// CHECK-NEXT: } while (on#0)
`);
});

test("the variables in the header of a `for` are its own, and each part may be absent", () => {
  const lowered = lowerSource(`export function f(on: boolean): void {
  for (let i: i32 = 0, j: i32 = 1; on; g(i)) g(j);
  for (g(1); ; ) break;
}
function g(n: i32): void {}`);
  const { locals } = accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: for (let i#[[I:[0-9]+]]: i32 = 0, let j#[[J:[0-9]+]]: i32 = 1; on#0; g@{{[0-9]+}}(i#[[I]])) {
// CHECK-NEXT: g@{{[0-9]+}}(j#[[J]])
// CHECK-NEXT: }
// CHECK-NEXT: for (g@{{[0-9]+}}(1); ; ) {
// CHECK-NEXT: break
`);
  const origins = [...locals].filter(({ name }) => name === "i" || name === "j").map(({ origin }) => origin);
  if (origins.join() !== "loop,loop") throw new Error(`the origins are ${origins.join()}`);
});

test("`for…of` runs over arrays and fixed arrays as they are, and over the code points of a string", () => {
  const lowered = lowerSource(`export function f(xs: i32[], pair: [i32, i32], text: string): void {
  for (const x of xs) g(x);
  for (let y of pair) g(y);
  for (const c of text) h(c);
}
function g(n: i32): void {}
function h(c: string): void {}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: for (x#{{[0-9]+}}: i32 of xs#{{[0-9]+}}) {
// CHECK: for (let y#{{[0-9]+}}: i32 of pair#{{[0-9]+}}) {
// CHECK: for (c#{{[0-9]+}}: string of str.chars(text#{{[0-9]+}})) {
`);
});

test("`for…of` can assign a variable that exists", () => {
  const lowered = lowerSource(`export function f(xs: i32[]): i32 {
  let last: i32 = 0;
  for (last of xs) {}
  return last;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: let last#[[LAST:[0-9]+]]: i32 = 0
// CHECK-NEXT: for (item#[[ITEM:[0-9]+]]: i32 of xs#{{[0-9]+}}) {
// CHECK-NEXT: last#[[LAST]] = item#[[ITEM]]
// CHECK-NEXT: }
`);
});

test("what `for…of` cannot iterate", () => {
  lowerRejected(`export function f(pair: [i32, string]): void {
  for (const x of pair) {} // @error MT2001 "tuple whose elements have different types"
}
export async function g(tasks: i32[]): Promise<void> {
  for await (const x of tasks) {} // @error MT2001 "for await"
}`);
});

test("a label stands for the loop or the statement it is on", () => {
  const lowered = lowerSource(`export function f(on: boolean): void {
  outer: for (;;) { inner: while (on) { if (on) continue outer; break inner; } }
  found: { if (on) break found; g(); }
  single: if (on) break single;
}
function g(): void {}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: outer: for (; ; ) {
// CHECK-NEXT: inner: while (on#0) {
// CHECK: continue outer
// CHECK: break inner
// CHECK: found: {
// CHECK: break found
// CHECK: g@{{[0-9]+}}()
// CHECK: single: if (on#0) {
// CHECK-NEXT: break single
`);
});
