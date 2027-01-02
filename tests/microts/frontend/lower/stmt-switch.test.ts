// `switch`.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("clauses without statements share the next body, and a body that completes falls through", () => {
  const lowered = lowerSource(`export function f(n: i32): void {
  switch (n) {
    case 1:
      g(1);
    default:
      g(2);
      break;
    case 2:
    case 3: { g(3); break; }
    case 4:
      g(4);
  }
}
function g(n: i32): void {}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: switch (n#0) {
// CHECK-NEXT: case 1: {
// CHECK-NEXT: g@{{[0-9]+}}(1)
// CHECK-NEXT: } fallthrough
// CHECK-NEXT: default: {
// CHECK-NEXT: g@{{[0-9]+}}(2)
// CHECK-NEXT: break
// CHECK-NEXT: }
// CHECK-NEXT: case 2: case 3: {
// CHECK: case 4: {
// CHECK-NEXT: g@{{[0-9]+}}(4)
// CHECK-NEXT: }
// CHECK-NEXT: }
`);
});

test("the clauses are one scope, and `default` may share a body with a label", () => {
  const lowered = lowerSource(`export function f(n: i32): i32 {
  switch (n) {
    case 1:
      const q: i32 = 1;
      return q;
    default:
    case 2:
      return 2;
  }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: case 1: {
// CHECK-NEXT: const q#[[Q:[0-9]+]]: i32 = 1
// CHECK-NEXT: return q#[[Q]]
// CHECK-NEXT: }
// CHECK-NEXT: case 2: default: {
// CHECK-NEXT: return 2
`);
});

test("a name of one clause is not used in another one", () => {
  lowerRejected(`export function f(n: i32): i32 {
  switch (n) {
    case 1:
      let a: i32 = 1;
      const { x, y } = { x: 1, y: 2 };
      function local(): i32 { return 3; }
      return a + x;
    case 2:
      a = 5; // @error MT2001 "the use of \`a\`"
      return a + local();
    case 3: { const x: i32 = 4; return x; }
    default:
      return [1].map((i) => i + y).length; // @error MT2001 "the use of \`y\`"
  }
}`);
});

test("a switch is exhaustive when its labels are every value of the type", () => {
  const lowered = lowerSource(`export function f(on: boolean): i32 {
  switch (on) { case true: return 1; case false: return 2; }
}
export function g(n: i32): void {
  switch (n) { case 1: return; }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: switch<exhaustive> (on#0) {
// CHECK-NOT: throw
`);
  expectHir(lowered.def("g"), `// CHECK: switch (n#`);
});

test("after every variant of an enum the value is `never`", () => {
  const lowered = lowerSource(`type Side = "left" | "right";
export function f(side: Side): i32 {
  switch (side) {
    case "left": return 1;
    case "right": return 2;
    default: { const rest: never = side; return rest; }
  }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: switch<exhaustive> (side#0) {
// CHECK-NEXT: case enum("left"): {
// CHECK: case enum("right"): {
// CHECK: default: {
// CHECK: const rest#[[R:[0-9]+]]: never = narrow<never,flow>(side#0)
// CHECK-NEXT: return coerce<from-never>(rest#[[R]])
`);
});

test("where TypeScript excluded a value before the switch, the end of the function traps", () => {
  const lowered = lowerSource(`type Side = "left" | "right";
export function f(side: Side): i32 {
  if (side === "left") return 0;
  switch (side) { case "right": return 1; }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: switch (side#0) {
// CHECK: throw "the end of a function without a result was reached"
`);
});

test("an absent value is a label like any other", () => {
  const lowered = lowerSource(`export function f(n: i32 | undefined): i32 {
  switch (n) { case undefined: return 0; case 2: return 2; default: return 3; }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: case none: {
// CHECK: case coerce<some>(2): {
`);
});

test("the name of a constant is a label with its value", () => {
  const lowered = lowerSource(`const LIMIT: i32 = 7;
export function f(n: i32): i32 {
  switch (n) { case LIMIT: return 1; default: return 2; }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: case 7: {`);
});

test("a label that is no constant is compared in order, before any clause runs", () => {
  const lowered = lowerSource(`export function f(n: i32, k: i32): i32 {
  switch (n) { case k: return 1; default: return 2; case 5: return 3; }
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: switch (seq {
// CHECK-NEXT: const subject#[[S:[0-9]+]]: i32 = n#
// CHECK-NEXT: => (subject#[[S]] === k#{{[0-9]+}}) ? 0 : ((subject#[[S]] === 5) ? 1 : -1)
// CHECK: case 0: {
// CHECK: default: {
// CHECK: case 1: {
`);
});

test("objects have no identity to compare", () => {
  lowerRejected(`export function f(p: { x: i32 }, q: { x: i32 }): void {
  switch (p) { case q: return; } // @error MT2040 "by its identity"
}`);
});
