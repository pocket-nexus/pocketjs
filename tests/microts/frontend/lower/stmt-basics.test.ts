// Variable statements, `if`, blocks, `throw`, and the statements that are rejected.
import { expect, test } from "bun:test";
import ts from "typescript";
import { STATEMENTS } from "../../../../microts/compiler/frontend/ts/stmts.ts";
import { accepted, codes, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("every kind of statement and of declaration at the top of a block has an entry", () => {
  const { SyntaxKind } = ts;
  const declarations = [
    SyntaxKind.Block,
    SyntaxKind.FunctionDeclaration,
    SyntaxKind.ClassDeclaration,
    SyntaxKind.InterfaceDeclaration,
    SyntaxKind.TypeAliasDeclaration,
    SyntaxKind.EnumDeclaration,
    SyntaxKind.ModuleDeclaration,
    SyntaxKind.ImportEqualsDeclaration,
    SyntaxKind.ImportDeclaration,
    SyntaxKind.ExportAssignment,
    SyntaxKind.ExportDeclaration,
  ];
  const statements = Array.from({ length: SyntaxKind.LastStatement - SyntaxKind.FirstStatement + 1 }, (_, i): ts.SyntaxKind => SyntaxKind.FirstStatement + i);
  expect([...statements, ...declarations].filter((kind) => !STATEMENTS.has(kind)).map((kind) => SyntaxKind[kind])).toEqual([]);
});

test("a statement with several declarators is one `let` per name, and one without a value has none", () => {
  const lowered = lowerSource(`export function f(n: i32): void {
  let a: i32, b: i32 = 1;
  const c = n, d = "s";
  let e: string | undefined;
  ;
}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: let a#{{[0-9]+}}: i32
// CHECK-NEXT: let b#{{[0-9]+}}: i32 = 1
// CHECK-NEXT: const c#{{[0-9]+}}: i32 = n#
// CHECK-NEXT: const d#{{[0-9]+}}: string = "s"
// CHECK-NEXT: let e#{{[0-9]+}}: string | undefined
// CHECK-NEXT: }
`);
});

test("`if` takes a block or a single statement in either branch", () => {
  const lowered = lowerSource(`export function f(on: boolean): void {
  if (on) g(1);
  if (on) { g(2); } else if (on) g(3); else { g(4); }
}
function g(n: i32): void {}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: if (on#0) {
// CHECK-NEXT: g@{{[0-9]+}}(1)
// CHECK-NEXT: }
// CHECK-NEXT: if (on#0) {
// CHECK-NEXT: g@{{[0-9]+}}(2)
// CHECK-NEXT: } else {
// CHECK-NEXT: if (on#0) {
// CHECK-NEXT: g@{{[0-9]+}}(3)
// CHECK-NEXT: } else {
// CHECK-NEXT: g@{{[0-9]+}}(4)
`);
});

test("a block is a scope: an inner name does not replace the outer one", () => {
  const lowered = lowerSource(`export function f(): i32 {
  const a: i32 = 1;
  { const a: i32 = 2; g(a); }
  return a;
}
function g(n: i32): void {}`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: const a#[[OUTER:[0-9]+]]: i32 = 1
// CHECK-NEXT: {
// CHECK-NEXT: const a#[[INNER:[0-9]+]]: i32 = 2
// CHECK-NEXT: g@{{[0-9]+}}(a#[[INNER]])
// CHECK-NEXT: }
// CHECK-NEXT: return a#[[OUTER]]
`);
});

test("a thrown error is its message, with or without `new`, and a displayable value is thrown as it is", () => {
  const lowered = lowerSource(`export function f(on: boolean, text: string, n: i32): void {
  if (on) throw new Error("bad");
  if (on) throw Error(text);
  if (on) throw new RangeError();
  if (on) throw n;
  if (on) throw stop();
}
function stop(): never { throw "stop"; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `
// CHECK: throw "bad"
// CHECK: throw text#
// CHECK: throw ""
// CHECK: throw n#
// CHECK-NOT: throw
// CHECK: stop@{{[0-9]+}}()
`);
});

test("an error is known by its declaration and not by its name", () => {
  lowerRejected(`export function f(on: boolean): void {
  if (on) throw Error(1); // @error MT2001 "throwing a value of type { code: i32 }"
}
function Error(n: i32): { code: i32 } { return stop(); }
function stop(): never { throw "stop"; }`);
});

test("what an error cannot carry is reported at the argument", () => {
  lowerRejected(`export function f(on: boolean, cause: string): void {
  if (on) throw new Error("x", { cause }); // @error MT2001 "second argument of an error"
}
export function g(p: { x: i32 }): void {
  throw p; // @error MT2001 "throwing a value of type { x: i32 }"
}`);
});

test("each statement the language does not have is one diagnostic that names an alternative", () => {
  const lowered = lowerRejected(`export function f(xs: i32[]): void {
  for (const key in xs) {} // @error MT2001 "for…in"
  debugger; // @error MT2001 "debugger"
  var a: i32 = 1; // @error MT2001 "var"
  for (var b of xs) {} // @error MT2001 "var"
  for (var c: i32 = 1; ; ) {} // @error MT2001 "var"
}
namespace N { export const a = 1; } // @error MT2001 "namespace"
namespace Types { export type A = i32; }
declare const ambient: i32; // @error MT2001 "declare"`);
  for (const { message, help } of lowered.diagnostics) expect({ message, hasHelp: help !== undefined }).toEqual({ message, hasHelp: true });
});

test("`!` on a variable proves nothing, so it is rejected", () => {
  lowerRejected(`export function f(): void {
  let a!: i32; // @error MT2001 "\`!\` in the declaration"
}`);
});

test("`try` is rejected once, and what its blocks contain is still looked at", () => {
  const lowered = lowerSource(`export function f(): i32 {
  try {
    debugger;
    return 1;
  } catch {
    return 2;
  } finally {
    debugger;
  }
}`);
  expect(codes(lowered).map((line) => line.split(": ")[0])).toEqual(["MT2001 2", "MT2001 3", "MT2001 8"]);
});
