// The top level of a module: bindings, enums and exports.
import { expect, test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("bindings are initialised in source order between the other statements", () => {
  const lowered = lowerSource(`export const first: i32 = make();
run();
if (flag()) run();
let second = first;
export let third: string | undefined;
function make(): i32 { return 1; }
function flag(): boolean { return true; }
function run(): void {}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: module-init init@{{[0-9]+}}(): void {
// CHECK-NEXT: init first@[[A:[0-9]+]] = make@{{[0-9]+}}()
// CHECK-NEXT: run@{{[0-9]+}}()
// CHECK-NEXT: if (flag@{{[0-9]+}}()) {
// CHECK: init second@[[B:[0-9]+]] = first@[[A]]
// CHECK-NEXT: init third@[[C:[0-9]+]] = none
// CHECK-NEXT: }
// CHECK-DAG: export const first@[[A]]: i32
// CHECK-DAG: let second@[[B]]: i32
// CHECK-DAG: export let third@[[C]]: string | undefined
`);
});

test("a binding in a block at the top level is a local of the initialiser", () => {
  const lowered = lowerSource(`{ const inner: i32 = 1; use(inner); }
for (let i: i32 = 0; ; ) { break; }
function use(n: i32): void {}`);
  accepted(lowered);
  expectHir(lowered.def("init"), `
// CHECK: const inner#[[I:[0-9]+]]: i32 = 1
// CHECK-NEXT: use@{{[0-9]+}}(inner#[[I]])
// CHECK: for (let i#{{[0-9]+}}: i32 = 0; ; ) {
`);
});

test("a member of an enum is the literal it stands for, in a plain and in a const enum", () => {
  const lowered = lowerSource(`export enum Dir { Up, Down = 4, Left }
const enum Mode { On = "on", Off = "off" }
export function f(d: Dir, m: Mode): void { f(Dir.Left, Mode.Off); }
export function g(d: Dir): i32 {
  switch (d) { case Dir.Up: return 1; case Dir.Down: case Dir.Left: return 2; }
}`);
  accepted(lowered);
  expectHir(lowered.text, `
// CHECK: f@{{[0-9]+}}({{.*}}5{{.*}}, {{.*}}"off"{{.*}})
// CHECK: switch<exhaustive> (d#
`);
});

test("a module-level variable without a value has to allow `undefined`", () => {
  lowerRejected(`let count: i32; // @error MT2001 "module-level variable without an initial value"
let maybe: i32 | undefined;
export function f(): void {}`);
});

test("`export default` of a value is a binding, and of a name an alias", () => {
  const value = lowerSource(`export default 7;`);
  accepted(value);
  expectHir(value.text, `// CHECK: init default@`);
  const alias = lowerSource(`const seven: i32 = 7;\nexport default seven;`);
  accepted(alias);
  expect(alias.text).not.toContain("init default@");
});

test("`import name = …`", () => {
  lowerRejected(`namespace N { export const a = 1; } // @error MT2001 "namespace"
import other = N.a; // @error MT2001 "import"
export function f(): void {}`);
});
