// Programs about the values of numbers, literals, unions, functions and classes, in
// `semantics/`. Each has the format of a conformance case, and its HIR gives the result the
// source gives in JavaScript.
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";
import { compareWithGuest, errorsOf, lowerSuite } from "./suites.ts";

test("the HIR of the programs gives the results of JavaScript", async () => {
  const suite = lowerSuite(fileURLToPath(new URL("./semantics", import.meta.url)));
  expect(suite.problems).toEqual([]);
  expect(suite.cases.length).toBe(6);
  expect(errorsOf(suite)).toEqual([]);
  expect(await compareWithGuest(suite)).toEqual([]);
}, 60_000);

test("a rounding function in the position of an integer is the conversion that saturates", () => {
  const lowered = lowerSource(`export function f(x: f64, y: f32, xs: i32[]): void {
    const a: i32 = Math.floor(x); const b: u8 = Math.round(x); const c: i32 | undefined = Math.ceil(y);
    const d = xs[Math.trunc(x)]; const e = Math.floor(x);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = num.floorToInt(x#0)
     // CHECK-NEXT: const b#{{[0-9]+}}: u8 = num.cast(math.round(x#0))
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 | undefined = coerce<some>(num.ceilToInt(y#1))
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 | undefined = xs#2[num.truncToInt(x#0)]
     // CHECK-NEXT: const e#{{[0-9]+}}: f64 = math.floor(x#0)`,
  );
});

test("only the rounding itself converts, and not a value computed from it", () => {
  lowerRejected(`export function f(x: f64): void {
    const a: i32 = Math.floor(x) + 0.5; // @error MT2007 "the value is f64 and the type here is i32"
    const b: i32 = Math.sqrt(x); // @error MT2007 "the value is f64 and the type here is i32"
    const held = Math.floor(x);
    const c: i32 = held; // @error MT2007 "the value is f64 and the type here is i32"
  }`);
});

test("a type argument has the number types of its constraint", () => {
  lowerRejected(`function total<T extends { w: f64 }>(xs: readonly T[]): f64 { return xs.reduce((n, x) => n + x.w, 0.0); }
    interface Named<U> { w: U; n: string }
    function named<U>(w: U): Named<U> { return { w, n: "a" }; }
    export function f(): f64 {
      const counted = [{ w: 1, n: "a" }];
      total([named(1)]); // @error MT2007 "the type argument T of total is { w: i32; n: string }"
      return total(counted); // @error MT2007 "the value is { w: i32; n: string }[]"
    }`);
});

test("a constant index and a constant of an unsigned type are checked", () => {
  lowerRejected(`export function f(xs: i32[]): void {
    const a = xs[1.5]; // @error MT2006 "1.5 has a fraction"
    const b: u32 = -(4 | 0); // @error MT2006 "-(4 | 0) is outside the range of u32"
  }`);
});

test("a value of a type parameter is compared with values of the same parameter only", () => {
  lowerRejected(`export function f<K extends "l" | "r">(k: K, other: K): boolean {
    const same = k === other;
    return same && k === "l"; // @error MT2001 "a comparison of a value of type K with one of type"
  }`);
});

test("an assertion to a type that was reported is reported once", () => {
  lowerRejected(`export function f(p: { x: i32 }): void {
    const q = p as unknown as { y: string }; // @error MT1031 "unknown"
  }`);
});

test("a field that one clause of a switch leaves without a value is missing", () => {
  lowerRejected(`class Size {
      width: i32;
      constructor(kind: i32) {
        switch (kind) { case 0: if (kind === 0) break; this.width = 1; break; default: this.width = 2; }
        this.grow(); // @error MT2011 "before \`width\` has a value"
        this.width = 3;
      }
      grow(): void {}
    }
    export const size = new Size(1);`);
});

test("a tuple of objects with different types is not iterated", () => {
  lowerRejected(`const rows = [{ k: "a", v: 1 }, { k: "b", v: 2 }] as const;
    export function f(): void {
      for (const row of rows) void row; // @error MT2001 "iterating over a tuple whose elements have different types"
    }`);
});
