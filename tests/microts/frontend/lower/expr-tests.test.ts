// Equality, order, conditions, the logical operators, and narrowing by them.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("equality compares two values of one type, or tests for an absent value", () => {
  const lowered = lowerSource(`type Mode = "on" | "off"; type Other = "off" | "no";
  export function f(a: i32, o: i32 | undefined, m: Mode, k: Other, s: string, p: { x: i32 } | undefined): void {
    const c = a === 1; const d = a !== 1; const e = o === 2; const g = o === undefined; const h = o !== undefined;
    const i = m === "on"; const j = m === s; const l = m === k; const n = p == null; const q = o === a; const r = s < "b";
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[A:a#[0-9]+]]: i32, let [[O:o#[0-9]+]]: i32 | undefined, let [[M:m#[0-9]+]]: Mode, let [[K:k#[0-9]+]]: Other, let [[S:s#[0-9]+]]: string, let [[P:p#[0-9]+]]:
     // CHECK-NEXT: const c#{{[0-9]+}}: boolean = [[A]] === 1
     // CHECK-NEXT: const d#{{[0-9]+}}: boolean = [[A]] !== 1
     // CHECK-NEXT: const e#{{[0-9]+}}: boolean = [[O]] === coerce<some>(2)
     // CHECK-NEXT: const g#{{[0-9]+}}: boolean = !(isSome [[O]])
     // CHECK-NEXT: const h#{{[0-9]+}}: boolean = isSome [[O]]
     // CHECK-NEXT: const i#{{[0-9]+}}: boolean = [[M]] === enum("on")
     // CHECK-NEXT: const j#{{[0-9]+}}: boolean = coerce<enum-to-str>([[M]]) === [[S]]
     // CHECK-NEXT: const l#{{[0-9]+}}: boolean = coerce<enum-widen>([[M]]) === coerce<enum-widen>([[K]])
     // CHECK-NEXT: const n#{{[0-9]+}}: boolean = !(isSome [[P]])
     // CHECK-NEXT: const q#{{[0-9]+}}: boolean = [[O]] === coerce<some>([[A]])
     // CHECK-NEXT: const r#{{[0-9]+}}: boolean = [[S]] < "b"`,
  );
});

test("a comparison of objects by their identity is MT2040, also inside a method of an array", () => {
  lowerRejected(`interface P { x: i32; }
  export function f(a: P, b: P, xs: P[]): void {
    const p = a === b; // @error MT2040 "\`===\` compares values of type P"
    const q = a !== b; // @error MT2040 "\`!==\`"
    const r = xs.includes(a); // @error MT2040 "\`includes\`"
    const s = xs.indexOf(a); // @error MT2040 "\`indexOf\`"
    const t = xs.lastIndexOf(a); // @error MT2040 "\`lastIndexOf\`"
  }`);
});

test("a condition of another type than boolean is the test JavaScript makes", () => {
  const lowered = lowerSource(`export function f(s: string, n: i32, x: f32, o: i32 | undefined, p: { x: i32 } | undefined): void {
    const a = s ? 1 : 2; const b = n ? 1 : 2; const c = !x; const d = o ? 1 : 2; const e = p ? p.x : 0;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = (s#{{[0-9]+}} !== "") ? 1 : 2
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 = (n#{{[0-9]+}} !== 0) ? 1 : 2
     // CHECK-NEXT: const c#{{[0-9]+}}: boolean = !(([[X:x#[0-9]+]] !== 0.0) && (!num.isNaN([[X]])))
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 = (optChain(o#{{[0-9]+}}, [[V:present#[0-9]+]]: i32 => [[V]] !== 0) ?? false) ? 1 : 2
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = (isSome [[P:p#[0-9]+]]) ? narrow<some,flow>([[P]]).x : 0`,
  );
});

test("the logical operators yield one of their operands", () => {
  const lowered = lowerSource(`export function f(o: i32 | undefined, s: string, b: boolean, g: () => void): i32 {
    b && g(); const a = s || "x"; const c = o ?? 1; const d = b && o !== undefined && o > 2;
    return o ?? (b ? 1 : 2);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[O:o#[0-9]+]]: i32 | undefined, let [[S:s#[0-9]+]]: string, let [[B:b#[0-9]+]]: boolean, let [[G:g#[0-9]+]]:
     // CHECK-NEXT: [[B]] ? [[G]]() : undefined
     // CHECK-NEXT: const a#{{[0-9]+}}: string = ([[S]] !== "") ? [[S]] : "x"
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 = [[O]] ?? 1
     // CHECK-NEXT: const d#{{[0-9]+}}: boolean = ([[B]] && (isSome [[O]])) && (narrow<some,flow>([[O]]) > 2)
     // CHECK-NEXT: return [[O]] ?? ([[B]] ? 1 : 2)`,
  );
});

test("a narrowed place stays a place", () => {
  const lowered = lowerSource(`type U = { kind: "a"; v: i32 } | { kind: "b"; s: string } | { kind: "c"; s: string };
  interface Box { o?: i32; u: U }
  export function f(b: Box, u: U, o: i32 | undefined): void {
    if (b.o !== undefined) { b.o += 1; const n = b.o; }
    if (o === undefined) return;
    const m = o;
    if (u.kind === "a") { const x = u.v; } else { const s = u.s; }
    if (b.u.kind === "b") { b.u.s = "q"; }
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: if (isSome [[B:b#[0-9]+]].o) {
     // CHECK-NEXT: narrow<some,flow>([[B]].o) += 1
     // CHECK-NEXT: const n#{{[0-9]+}}: i32 = narrow<some,flow>([[B]].o)
     // CHECK: const m#{{[0-9]+}}: i32 = narrow<some,flow>(o#{{[0-9]+}})
     // CHECK: const x#{{[0-9]+}}: i32 = narrow<variant,flow>([[U:u#[0-9]+]]).v
     // CHECK: const s#{{[0-9]+}}: string = narrow<subunion,flow>([[U]]).s
     // CHECK: if ([[B]].u.kind === enum("b")) {
     // CHECK-NEXT: narrow<variant,flow>([[B]].u).s = "q"`,
  );
});

test("an element of T | undefined in a generic function narrows to T", () => {
  const lowered = lowerSource(`export function last<T>(xs: T[], other: T): T { const x = xs[xs.length - 1]; return x !== undefined ? x : other; }
  export function first<T>(xs: T[]): T { return xs[0]!; }`);
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: return (!(isUndefined [[X:x#[0-9]+]])) ? narrow<some,flow>([[X]]) : other#{{[0-9]+}}
     // CHECK: return narrow<some,assert>(xs#{{[0-9]+}}[0])`,
  );
});

test("the use of a rejected operand is not reported again", () => {
  lowerRejected(`export function f(o: RegExp | null, m: Map<string, i32>, u: unknown): void { // @error MT1033 "RegExp" @error MT1033 "Map" @error MT1031
    const a = o === null; const b = m.size; const c = m.has("x"); const d = typeof u === "string"; const e = o ?? 1;
  }`);
});
