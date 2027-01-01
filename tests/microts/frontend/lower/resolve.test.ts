import { expect, test } from "bun:test";
import { accepted, codes, expectHir, lowerSource } from "./kit.ts";

test("an import is the definition it names, whatever it is called here", () => {
  const lowered = lowerSource({
    "main.ts": `import { f as g, v as f } from "./a"; import * as ns from "./a"; export function use(): string { g(); ns.f(); return f; }`,
    "a.ts": `export function f(): void {} export const v = "v";`,
  });
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: export function [[F:f@[0-9]+]](): void {}
     // CHECK: export const [[V:v@[0-9]+]]: string
     // CHECK: export function use@{{[0-9]+}}(): string {
     // CHECK-NEXT: [[F]]()
     // CHECK-NEXT: [[F]]()
     // CHECK-NEXT: return [[V]]`,
  );
});

test("an inner name hides an outer one inside its block only", () => {
  const lowered = lowerSource(`const x: i32 = 1;
    export function f(x: string): string { if (true) { const x: boolean = true; g(x); } return x; }
    function g(b: boolean): void {}
    export function h(): i32 { return x; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: function f@{{[0-9]+}}(let x#[[PARAM:[0-9]+]]: string): string {
     // CHECK: const x#[[INNER:[0-9]+]]: boolean = true
     // CHECK-NEXT: g@{{[0-9]+}}(x#[[INNER]])
     // CHECK: return x#[[PARAM]]`,
  );
  expectHir(lowered.def("h"), `// CHECK: return x@{{[0-9]+}}`);
});

test("a local named like an import or a global is the local", () => {
  const lowered = lowerSource({
    "main.ts": `import { a } from "./a"; export function f(): string { const a = "local"; return a; } export function g(undefined: string): string { return undefined; } export const b = a;`,
    "a.ts": `export const a = "module";`,
  });
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: const a#[[A:[0-9]+]]: string = "local"\n// CHECK-NEXT: return a#[[A]]`);
  expectHir(lowered.def("g"), `// CHECK: return undefined#{{[0-9]+}}`);
});

test("an API of the other framework is MT0020", () => {
  const lowered = lowerSource({ "main.ts": `import { ref } from "vue"; export const s = ref("a"); export const t = "after";` });
  expect(codes(lowered)).toEqual(["MT0020 1: ref"]);
  expectHir(lowered.text, `// CHECK: init t@{{[0-9]+}} = "after"`);
});
