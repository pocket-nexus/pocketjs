// The const-function rule: a `const` whose initialiser is an arrow or a function expression
// is a function definition and has no slot.
import { describe, test } from "bun:test";
import { accepted, expectHir, lowerSource } from "./kit.ts";

describe("the const-function rule", () => {
  test("a local function is a definition inside its function, referred to by itself and by later ones", () => {
    const lowered = lowerSource(`export function outer(): i32 {
      const self = (x: i32): i32 => self(x);
      const named = function (): i32 { return late(); };
      function late(): i32 { return self(2); }
      return named();
    }`);
    accepted(lowered);
    expectHir(
      lowered.text,
      `// CHECK: export function [[OUTER:outer@[0-9]+]](): i32 {
       // CHECK-NEXT: return lambda([[NAMED:named@[0-9]+]])()
       // CHECK-NEXT: }
       // CHECK: lambda [[SELF:self@[0-9]+]](let x#[[X:[0-9]+]]: i32): i32 in [[OUTER]] {
       // CHECK-NEXT: return lambda([[SELF]])(x#[[X]])
       // CHECK: lambda [[NAMED]](): i32 in [[OUTER]] {
       // CHECK-NEXT: return lambda([[LATE:late@[0-9]+]])()
       // CHECK: lambda [[LATE]](): i32 in [[OUTER]] {
       // CHECK-NEXT: return lambda([[SELF]])(2)`,
    );
  });

  test("a module-level one is a function that other functions call", () => {
    const lowered = lowerSource(`export function use(): i32 { return f(1); } export const f = (x: i32): i32 => x;`);
    accepted(lowered);
    expectHir(
      lowered.text,
      `// CHECK: module-init init@{{[0-9]+}}(): void {}
       // CHECK: return [[F:f@[0-9]+]](1)
       // CHECK: export function [[F]](let x#{{[0-9]+}}: i32): i32 {`,
    );
  });

  test("it can be generic", () => {
    const lowered = lowerSource(`export function wrap<T>(x: T): T { const inner = (y: T): T => y; return inner(x); } export const id = <T,>(x: T): T => x;`);
    accepted(lowered);
    expectHir(lowered.def("id"), `// CHECK: function id@{{[0-9]+}}<T@[[T:[0-9]+]]>(let x#{{[0-9]+}}: T@[[T]]): T@[[T]] {`);
    expectHir(lowered.def("inner"), `// CHECK: lambda inner@{{[0-9]+}}(let y#{{[0-9]+}}: T@[[T:[0-9]+]]): T@[[T]] in wrap@`);
  });

  test("a `let`, and a `const` whose type is no function type, hold a function value", () => {
    const lowered = lowerSource(`export function f(): void {
      let changing = (x: i32): i32 => x;
      const optional: ((x: i32) => i32) | undefined = (x) => x;
    }`);
    accepted(lowered);
    expectHir(
      lowered.def("f"),
      `// CHECK: let changing#{{[0-9]+}}: (a: i32) => i32 = lambda(lambda@{{[0-9]+}})
       // CHECK-NEXT: const optional#{{[0-9]+}}: ((a: i32) => i32) | undefined = coerce<some>(lambda(lambda@{{[0-9]+}}))`,
    );
  });

  test("a parameter without a type takes that of the position", () => {
    const lowered = lowerSource(`export function f(): void { g((x) => x); } function g(h: (x: u8) => u8): void {}`);
    accepted(lowered);
    expectHir(lowered.text, `// CHECK: lambda lambda@{{[0-9]+}}(let x#{{[0-9]+}}: u8): u8 in f@`);
  });
});
