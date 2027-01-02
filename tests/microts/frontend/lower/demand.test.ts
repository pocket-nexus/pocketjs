import { expect, test } from "bun:test";
import { printTy } from "../../../../microts/compiler/types/print.ts";
import { accepted, codes, expectHir, lowerSource } from "./kit.ts";

test("the type of a later declaration is found when it is needed, and the declaration stays in its place", () => {
  const lowered = lowerSource(`export function f() { return last; }
    const first = "1";
    const last = g(1);
    function g(a: i32) { const inner = a; return inner; }`);
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: module-init
     // CHECK-NEXT: init first@{{[0-9]+}} = "1"
     // CHECK-NEXT: init last@[[LAST:[0-9]+]] = g@{{[0-9]+}}(1)
     // CHECK-NEXT: }
     // CHECK: export function f@{{[0-9]+}}(): i32 {
     // CHECK-NEXT: return last@[[LAST]]
     // CHECK: function g@{{[0-9]+}}(let a#{{[0-9]+}}: i32): i32 {`,
  );
});

test("types are found across the modules of a cycle", () => {
  const num = `import type { i32 } from "@pocketjs/framework/solid/std"; `;
  const lowered = lowerSource({
    "main.ts": `import { make } from "./a"; export const v = make();`,
    "a.ts": `${num}import { v } from "./main"; export function make() { return seven; } const seven: i32 = 7; export function read() { return v; }`,
  });
  accepted(lowered);
  expectHir(lowered.def("read"), `// CHECK: function read@{{[0-9]+}}(): i32 {`);
  expectHir(lowered.def("v"), `// CHECK: const v@{{[0-9]+}}: i32`);
});

test("a function used at two places is lowered once", () => {
  const lowered = lowerSource(`export const a = f(); export const b = f(); function f() { return /2/; }`);
  expect(codes(lowered)).toEqual(["MT2001 1: /2/"]);
});

test("a variable whose type depends on its own initialiser is MT2009, once", () => {
  const lowered = lowerSource(`const x = f();\nfunction f() {\nconst y = x;\nreturn 1; }\nexport const z = x;`);
  expect(codes(lowered)).toEqual(["MT2009 3: x"]);
  // The cycle does not spread: the function still decides the type.
  expectHir(lowered.text, `// CHECK-DAG: const x@{{[0-9]+}}: i32\n// CHECK-DAG: export const z@{{[0-9]+}}: i32`);
});

test("an annotation breaks the cycle", () => {
  accepted(lowerSource(`const x: i32 = f(); function f() { const y = x; return y; } export const z = x;`));
  accepted(lowerSource(`export function f(): i32 { const y = f(); return y; }`));
});

test("a recursive function without a result type has the one TypeScript finds, unless that is a plain number", () => {
  const decided = lowerSource(`export function f() { const y = f(); return true; }`);
  accepted(decided);
  expectHir(decided.def("f"), `// CHECK: function f@{{[0-9]+}}(): boolean {`);
  const open = lowerSource(`export function f() {\nconst y = f();\nreturn 1; }\nexport const after = "after";`);
  expect(codes(open)).toEqual(["MT2009 2: f"]);
  expectHir(open.text, `// CHECK: init after@{{[0-9]+}} = "after"`);
});

test("the type of an unannotated field comes from its initialiser, which may refer to a later constant", () => {
  const lowered = lowerSource(`export class P { x = one; }\nconst one: u8 = 1;\nexport function f(p: P): void {}`);
  accepted(lowered);
  const { types, program } = lowered;
  const ctor = [...program.defs].find(({ name }) => name === "P");
  const instance = ctor?.kind === "fn" ? types.get(ctor.ret) : undefined;
  if (instance?.kind !== "object") throw new Error("the constructor returns no object");
  expect(types.shape(instance.shape).fields.map(({ name, ty }) => `${name}: ${printTy(types, ty)}`)).toEqual(["x: u8"]);
});
