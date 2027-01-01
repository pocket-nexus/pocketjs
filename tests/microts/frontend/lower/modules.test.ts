import { describe, expect, test } from "bun:test";
import { accepted, codes, expectHir, lowerSource } from "./kit.ts";

/** Numeric types for the files of a program with several. */
const NUM = `import type { i32 } from "@pocketjs/framework/solid/std"; `;

const names = (files: Readonly<Record<string, string>>): readonly string[] => [...lowerSource(files).program.modules].map(({ name }) => name);

describe("module order", () => {
  const files = {
    "main.ts": `${NUM}import { b } from "./b"; import "./effect"; import type { T } from "./types"; export { type V } from "./again"; import { type U } from "./marked";
      export const t: i32 = 1; export function main(x: T, y: U): i32 { return b(); }`,
    "b.ts": `${NUM}import { c } from "./c"; export function b(): i32 { return c(); } export const vb: i32 = 2;`,
    "c.ts": `${NUM}import { b } from "./b"; import { t } from "./main"; export function c(): i32 { return b(); } export function d(): i32 { return t; }`,
    "effect.ts": `export const e = "x";`,
    "types.ts": `export type T = string; export const never = "n";`,
    "marked.ts": `export type U = string; export const loaded = "m";`,
    "again.ts": `export type V = string; export const loaded = "a";`,
  };

  test("dependencies come first, and a cycle ends at the module that is being visited", () => {
    // `import type` leaves no import behind; `import { type U }` and `export { type V }` do.
    expect(names(files)).toEqual(["c", "b", "effect", "again", "marked", "main"]);
  });

  test("every edge is recorded, those of the cycle too", () => {
    const { text } = lowerSource(files);
    expectHir(
      text,
      `// CHECK-LABEL: source module "c" {
       // CHECK-NEXT: import "b"
       // CHECK-NEXT: import "main"
       // CHECK: return b@[[B:[0-9]+]]()
       // CHECK: return t@[[T:[0-9]+]]
       // CHECK-LABEL: source module "b" {
       // CHECK-NEXT: import "c"
       // CHECK: export function b@[[B]](): i32 {
       // CHECK-LABEL: source module "effect" {
       // CHECK-LABEL: source module "main" {
       // CHECK-NEXT: import "b"
       // CHECK-NEXT: import "effect"
       // CHECK-NEXT: import "again"
       // CHECK-NEXT: import "marked"
       // CHECK-NOT: import
       // CHECK: init t@[[T]] = 1`,
    );
  });

  test("siblings are evaluated in the order of the imports and re-exports", () => {
    expect(
      names({
        "main.ts": `export * from "./z"; import { y } from "./y"; export { x } from "./x"; export const m = y;`,
        "x.ts": `export const x = "x";`,
        "y.ts": `export const y = "y";`,
        "z.ts": `export const z = "z";`,
      }),
    ).toEqual(["z", "y", "x", "main"]);
  });

  test("the name of a module is its path below the root, with the extension when two files differ in it", () => {
    expect(
      names({
        "main.ts": `import { a } from "./lib/a"; import { b } from "./lib/b"; import { c } from "./lib/b.tsx"; export const m = [a, b, c].length;`,
        "lib/a.ts": `export const a = "a";`,
        "lib/b.ts": `export const b = "b";`,
        "lib/b.tsx": `export const c = "c";`,
      }),
    ).toEqual(["lib/a", "lib/b.ts", "lib/b.tsx", "main"]);
  });

  test("a module that is not part of the application is MT2010, once per import", () => {
    const lowered = lowerSource({ "main.ts": `import { readFileSync } from "node:fs";\nexport const a = "after";` });
    expect(codes(lowered)).toEqual([`MT2010 1: "node:fs"`]);
    expectHir(lowered.text, `// CHECK: init a@{{[0-9]+}} = "after"`);
  });
});

describe("exports", () => {
  test("re-exports name the definition of the other module", () => {
    const lowered = lowerSource({
      "main.ts": `${NUM}export * from "./a"; export { inner as renamed } from "./a"; export { default as fallback } from "./d";
        import call, { own } from "./e"; import * as ns from "./a"; export { own as again };
        export const r: i32 = call(); export const q: i32 = ns.inner();`,
      "a.ts": `${NUM}export function inner(): i32 { return 1; } export * from "./deep"; export default "hidden";`,
      "deep.ts": `${NUM}export const deep: i32 = 7;`,
      "d.ts": `${NUM}export default function (): i32 { return 3; }`,
      "e.ts": `${NUM}function named(): i32 { return 2; } export const own: i32 = 9; export default named;`,
    });
    accepted(lowered);
    expectHir(
      lowered.text,
      `// CHECK-LABEL: source module "deep" {
       // CHECK: export deep = [[DEEP:deep@[0-9]+]]
       // CHECK-LABEL: source module "a" {
       // CHECK-DAG: export inner = [[INNER:inner@[0-9]+]]
       // CHECK-DAG: export default = default@{{[0-9]+}}
       // CHECK-DAG: export deep = [[DEEP]]
       // CHECK-LABEL: source module "d" {
       // CHECK: export default = [[FALLBACK:default@[0-9]+]]
       // CHECK-LABEL: source module "e" {
       // CHECK-DAG: export own = [[OWN:own@[0-9]+]]
       // CHECK-DAG: export default = [[NAMED:named@[0-9]+]]
       // CHECK-LABEL: source module "main" {
       // CHECK-DAG: export renamed = [[INNER]]
       // CHECK-DAG: export fallback = [[FALLBACK]]
       // CHECK-DAG: export again = [[OWN]]
       // CHECK-DAG: export inner = [[INNER]]
       // CHECK-DAG: export deep = [[DEEP]]
       // CHECK: init r@{{[0-9]+}} = [[NAMED]]()
       // CHECK-NEXT: init q@{{[0-9]+}} = [[INNER]]()`,
    );
  });

  test("`export *` does not export the default", () => {
    const { program } = lowerSource({ "main.ts": `export * from "./a";`, "a.ts": `export const x = "x"; export default "hidden";` });
    const [a, main] = [...program.modules];
    expect([...(a?.exports.keys() ?? [])]).toEqual(["x", "default"]);
    expect([...(main?.exports.keys() ?? [])]).toEqual(["x"]);
  });

  test("a default export of an expression is a constant of the module", () => {
    const lowered = lowerSource({ "main.ts": `import v from "./v"; export const w = v;`, "v.ts": `export default "text";` });
    accepted(lowered);
    expectHir(
      lowered.text,
      `// CHECK: init [[V:default@[0-9]+]] = "text"
       // CHECK: export const [[V]]: string
       // CHECK-LABEL: source module "main" {
       // CHECK: init w@{{[0-9]+}} = [[V]]`,
    );
  });
});
