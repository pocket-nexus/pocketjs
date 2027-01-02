import { expect, test } from "bun:test";
import { codes, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("each unsupported construct is one diagnostic, and lowering continues after it", () => {
  const lowered = lowerRejected(`export function f(a: i32): i32 {
    const p = typeof a; // @error MT2001 "typeof"
    debugger; // @error MT2001 "debugger"
    const s = "after";
    return a;
  }`);
  expectHir(
    lowered.def("f"),
    `// CHECK: const p#{{[0-9]+}}: <error> = error
     // CHECK-NEXT: const s#{{[0-9]+}}: string = "after"
     // CHECK-NEXT: return a#{{[0-9]+}}`,
  );
});

test("the use of a rejected value is not reported again", () => {
  lowerRejected(`var old = "x"; // @error MT2001
    export const a = old;
    export const b = a;
    export function f(): string { return b; }`);
});

test("a declaration in a source module that has no code is rejected where it is written", () => {
  lowerRejected(`declare const q: i32; // @error MT2001 "of a variable in a source module"
    export function f(): i32 { return q; }`);
});

test("a number literal has to fit its type", () => {
  const lowered = lowerRejected(`export const a: u8 = 300; // @error MT2006 "300"
    export const b: i8 = 1.5; // @error MT2006 "1.5"
    export const c: f32 = 1;
    export const d = 2;`);
  expectHir(lowered.def("c"), `// CHECK: const c@{{[0-9]+}}: f32`);
  expectHir(lowered.def("d"), `// CHECK: const d@{{[0-9]+}}: i32`);
});

test("an error of TypeScript stops before anything is lowered", () => {
  expect(() => lowerSource(`export const a: i32 = "text";`)).toThrow("TS2322");
});

test("diagnostics come in the order of the modules", () => {
  const lowered = lowerSource({ "main.ts": `import { a } from "./a"; export const m = a; export const n = /1/;`, "a.ts": `export const a = /2/;` });
  expect(codes(lowered)).toEqual(["MT2001 1: /2/", "MT2001 1: /1/"]);
});

test("a static member of an object that is evaluated reports the object", () => {
  lowerRejected(`class Ticket { static issued: i32 = 0; }
    enum Kind { A }
    function use(): void {}
    export const a = (use(), Ticket).issued; // @error MT2001 "class Ticket as a value"
    export const b = (use(), Math).sqrt(4); // @error MT2001 ""
    export const c = (use(), Kind).A; // @error MT2001 "enum Kind as a value"`);
});

test("one diagnostic for a value whose type was reported", () => {
  lowerRejected(`export function f(a: string | undefined, n: i32): void {
    const c = a && n; // @error MT1032
    const d = [c, c];
  }`);
});

test("a class with a rejected field has no instance and says nothing more", () => {
  lowerRejected(`export class A {
    "#p" = 1; // @error MT2001 "\`#\`"
    get(): i32 { return 1; }
  }
  export const a = new A().get();`);
});
