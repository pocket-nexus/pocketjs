// Functions as values: which ones have a definition of their own, results, recursion, `this`.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("a `const` that holds a function is the function, at module level and inside a function", () => {
  const lowered = lowerSource(`const twice = (n: i32) => n;
export function f(n: i32): i32 {
  const inner = () => n;
  const other = function named(m: i32) { return twice(m); };
  other(1);
  return inner();
}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: function twice@[[TWICE:[0-9]+]](let n#[[N:[0-9]+]]: i32): i32 {
// CHECK-NEXT: return n#[[N]]
// CHECK: export function f@[[F:[0-9]+]](
// CHECK-NEXT: lambda(other@[[OTHER:[0-9]+]])(1)
// CHECK-NEXT: return lambda(inner@[[INNER:[0-9]+]])()
// CHECK: lambda inner@[[INNER]](): i32 in f@[[F]] {
// CHECK: lambda other@[[OTHER]](let m#{{[0-9]+}}: i32): i32 in f@[[F]] {
// CHECK-NEXT: return twice@[[TWICE]](m#
`);
});

test("a `let` that holds a function is a variable, and so is a `const` of an optional function type", () => {
  const lowered = lowerSource(`export function f(): void {
  let a = (n: i32) => n;
  const b: ((n: i32) => void) | undefined = (n) => {};
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: let a#{{[0-9]+}}: (a: i32) => i32 = lambda(
// CHECK: const b#{{[0-9]+}}: ((a: i32) => void) | undefined = coerce<some>(lambda(
`);
});

test("a nested declaration is visible in its whole block, and two of them can call each other", () => {
  const lowered = lowerSource(`export function f(on: boolean): boolean {
  return even(on);
  function even(on: boolean): boolean { if (on) return odd(on); return true; }
  function odd(on: boolean): boolean { return even(on); }
}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: return lambda(even@[[EVEN:[0-9]+]])(on#
// CHECK: lambda even@[[EVEN]](
// CHECK: return lambda(odd@[[ODD:[0-9]+]])(
// CHECK: lambda odd@[[ODD]](
// CHECK: return lambda(even@[[EVEN]])(
`);
});

test("the result is the common type of the returns, and an end that is reached adds `undefined`", () => {
  const lowered = lowerSource(`export function some(on: boolean) { if (on) return one(); }
export function flag(on: boolean) { if (on) return true; return false; }
export function none(on: boolean) { if (on) return; }
export function stops() { throw "x"; }
export const never = () => { throw "x"; };
function one(): i32 { return 1; }`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: export function some@{{[0-9]+}}({{.*}}): i32 | undefined {
// CHECK: return coerce<some>(one@{{[0-9]+}}())
// CHECK: return none
// CHECK: export function flag@{{[0-9]+}}({{.*}}): boolean {
// CHECK: export function none@{{[0-9]+}}({{.*}}): void {
// CHECK: export function stops@{{[0-9]+}}(): void {
// CHECK: export function never@{{[0-9]+}}(): never {
`);
});

test("a position that expects no result drops the value of an arrow function", () => {
  const lowered = lowerSource(`export function f(): void {
  run(() => one());
  run(() => { return one(); });
}
function run(work: () => void): void { work(); }
function one(): i32 { return 1; }`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: lambda lambda@{{[0-9]+}}(): void in
// CHECK-NEXT: one@{{[0-9]+}}()
// CHECK-NEXT: }
// CHECK: lambda lambda@{{[0-9]+}}(): void in
// CHECK-NEXT: one@{{[0-9]+}}()
// CHECK-NEXT: return
// CHECK-NEXT: }
`);
});

test("a recursive function without a result type needs one where the kind of a number is open", () => {
  lowerRejected(`export function down(n: i32, on: boolean) {
  if (on) return 1;
  return down(n, on); // @error MT2009 "the result type of down"
}`);
  const lowered = lowerSource(`export function text(on: boolean) { if (on) return "a"; return text(on); }`);
  expectHir(lowered.def("text"), `// CHECK: function text@{{[0-9]+}}({{.*}}): string {`);
});

test("`this` in an arrow function is that of the method around it", () => {
  const lowered = lowerSource(`export class Counter {
  run(): void { later(() => { use(this); }); }
}
function later(work: () => void): void { work(); }
function use(counter: Counter): void {}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: method Counter.run@{{[0-9]+}}(this#[[THIS:[0-9]+]]: Counter): void {
// CHECK: lambda lambda@{{[0-9]+}}(): void in Counter.run@
// CHECK-NEXT: use@{{[0-9]+}}(this#[[THIS]])
`);
});

test("functions that have no value of one type, and generators", () => {
  lowerRejected(`export function f(): void {
  let identity = <T,>(value: T): T => value; // @error MT1039 "generic function"
}
export function* numbers() {} // @error MT2001 "generator"
const more = function* () {}; // @error MT2001 "generator"
export function one(n: i32): i32; // @error MT2001 "overloads"
export function one(n: string): i32;
export function one(n: i32 | string): i32 { return 1; }
declare function outside(): void; // @error MT2001 "declare function"`);
});
