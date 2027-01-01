// Every kind of expression outside the language is one diagnostic that names it, and lowering goes on.
import { test } from "bun:test";
import { expectHir, lowerRejected } from "./kit.ts";

test("an expression outside the language is one diagnostic", () => {
  const lowered = lowerRejected(`export function f(a: i32, s: string, o: { x?: i32 }): i32 {
    const b = null; // @error MT2001 "\`null\`"
    const c = 1n; // @error MT2001 "a BigInt literal"
    const d = /a/; // @error MT2001 "a regular expression"
    const e = typeof a; // @error MT2001 "\`typeof\`"
    delete o.x; // @error MT2001 "\`delete\`"
    const g = class {}; // @error MT2001 "a class expression"
    const i = import.meta; // @error MT2001 "\`import.meta\`"
    const k = [1, , 2]; // @error MT2001 "a hole"
    const l = "x" in o; // @error MT2001 "\`in\`"
    const q = o instanceof Array; // @error MT2001 "\`instanceof\`"
    const m = Math; // @error MT2001 "Math"
    const n = Math.floor; // @error MT2001 "floor"
    const p = s.slice; // @error MT2001 "\`slice\` as a value"
    void a;
    return a;
  }`);
  expectHir(lowered.def("f"), `// CHECK: const p#{{[0-9]+}}: <error> = error\n// CHECK: return a#{{[0-9]+}}`);
});

test("await and tagged templates", () => {
  lowerRejected(`export async function f(p: Promise<i32>): Promise<void> {
    await p; // @error MT2001 "\`await\`"
  }`);
  lowerRejected(`function tag(a: readonly string[]): void {}
  export function f(): void {
    tag\`a\`; // @error MT2001 "a tagged template"
  }`);
});
