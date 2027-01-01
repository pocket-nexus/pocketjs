// Object, array and tuple literals, and text.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("the properties of an object literal are evaluated as written, at the types of the fields", () => {
  const lowered = lowerSource(`interface P { x: i32; y?: i32; } interface L { a: P; b: string } type U = { kind: "a"; v: i32 } | { kind: "b"; s: string };
  export function f(p: P, x: i32): void {
    const a: P = { x }; const b: P = { y: 2, x: 1 }; const c: P = { ...p, x: 3 }; const d = { a: 1, b: "s" }; const e: L = { a: { x: 1 }, b: "q" }; const u: U = { kind: "a", v: 1 };
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: P = P { x: x#{{[0-9]+}} }
     // CHECK-NEXT: const b#{{[0-9]+}}: P = P { y: coerce<some>(2), x: 1 }
     // CHECK-NEXT: const c#{{[0-9]+}}: P = P { ...p#{{[0-9]+}}, x: 3 }
     // CHECK-NEXT: const d#{{[0-9]+}}: { a: i32; b: string } = { a: 1, b: "s" }
     // CHECK-NEXT: const e#{{[0-9]+}}: L = L { a: P { x: 1 }, b: "q" }
     // CHECK-NEXT: const u#{{[0-9]+}}: U = coerce<variant-to-union>({ kind: enum("a"), v: 1 })`,
  );
});

test("the items of an array literal have the element type of the position, or one they share", () => {
  const lowered = lowerSource(`export function f(xs: i32[], s: string): void {
    const a = [1, 2]; const b: f32[] = [1, 2.5]; const c: [i32, string] = [1, "a"]; const d = [...xs, 1]; const e: string[] = [...s];
    const g: u8[] = []; const h = [1, 2.5]; const i: (i32 | undefined)[] = [1, undefined];
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32[] = [1, 2]
     // CHECK-NEXT: const b#{{[0-9]+}}: f32[] = [1.0, 2.5]
     // CHECK-NEXT: const c#{{[0-9]+}}: [i32, string] = tuple(1, "a")
     // CHECK-NEXT: const d#{{[0-9]+}}: i32[] = [...xs#{{[0-9]+}}, 1]
     // CHECK-NEXT: const e#{{[0-9]+}}: string[] = [...str.chars(s#{{[0-9]+}})]
     // CHECK-NEXT: const g#{{[0-9]+}}: u8[] = []
     // CHECK-NEXT: const h#{{[0-9]+}}: f64[] = [1.0, 2.5]
     // CHECK-NEXT: const i#{{[0-9]+}}: (i32 | undefined)[] = [coerce<some>(1), none]`,
  );
});

test("an array without an element type is rejected", () => {
  lowerRejected(`export function f(): void {
    const a = []; // @error MT2014 "is not determined here"
    const b = [1, "a"]; // @error MT2008 "string and i32"
  }`);
});

test("a template and a + of strings are one text", () => {
  const lowered = lowerSource(`type Mode = "on" | "off";
  export function f(n: i32, s: string, m: Mode, o: i32 | undefined): void {
    const a = \`n=\${n} \${s}\`; const b = s + 1 + 2; const c = 1 + 2 + s; const d = s + (n + 1) + m; const e = \`\${o}\`; const g = \`\${s}\`; const h = "a" + "b";
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: string = \`n=\${[[N:n#[0-9]+]]} \${[[S:s#[0-9]+]]}\`
     // CHECK-NEXT: const b#{{[0-9]+}}: string = \`\${[[S]]}\${1}\${2}\`
     // CHECK-NEXT: const c#{{[0-9]+}}: string = \`\${3}\${[[S]]}\`
     // CHECK-NEXT: const d#{{[0-9]+}}: string = \`\${[[S]]}\${[[N]] + 1}\${m#{{[0-9]+}}}\`
     // CHECK-NEXT: const e#{{[0-9]+}}: string = \`\${o#{{[0-9]+}}}\`
     // CHECK-NEXT: const g#{{[0-9]+}}: string = [[S]]
     // CHECK-NEXT: const h#{{[0-9]+}}: string = "ab"`,
  );
});

test("a value without a text form is MT2013", () => {
  lowerRejected(`export function f(p: { x: i32 }, xs: (() => void)[]): void {
    const a = \`\${p}\`; // @error MT2013 "{ x: i32 }"
    const b = "" + xs; // @error MT2013 "(() => void)[]"
  }`);
});
