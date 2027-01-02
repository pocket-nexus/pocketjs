// Calls, `new`, accessors, and the type arguments of generic functions.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("an argument that is left out is none, and the arguments of a rest parameter are one array", () => {
  const lowered = lowerSource(`function g(a: f32, b?: i32, ...rest: i32[]): void {}
  export function f(h: (x: f32) => i32, xs: i32[]): void { g(1); g(1, 2, 3, 4); g(1, undefined, ...xs); const a = h(2); const b = ((q: i32) => q + 1)(2); }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: [[G:g@[0-9]+]](1.0, none, [])
     // CHECK-NEXT: [[G]](1.0, coerce<some>(2), [3, 4])
     // CHECK-NEXT: [[G]](1.0, none, [...xs#{{[0-9]+}}])
     // CHECK-NEXT: const a#{{[0-9]+}}: i32 = h#{{[0-9]+}}(2.0)
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 = lambda(lambda@{{[0-9]+}})(2)`,
  );
});

test("a method, a static method, an accessor and a constructor are calls of a definition", () => {
  const lowered = lowerSource(`class C { n: i32 = 0; static make(): C { return new C(); } get twice(): i32 { return this.n * 2; } add(a: i32, b: i32 = 2): i32 { return a + b; } }
  export function f(c: C): void { const a = c.add(1); const b = c.twice; const d = C.make(); const e = new C(); }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = C.add@{{[0-9]+}}([[C:c#[0-9]+]], 1, none)
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 = C.twice@{{[0-9]+}}([[C]])
     // CHECK-NEXT: const d#{{[0-9]+}}: C = C.make@{{[0-9]+}}()
     // CHECK-NEXT: const e#{{[0-9]+}}: C = C@{{[0-9]+}}()`,
  );
});

test("type arguments come from the call, the arguments, or the expected type", () => {
  const lowered = lowerSource(`interface Has { x: i32; }
  function id<T>(a: T): T { return a; }
  function pair<A, B>(a: A, b: B): [A, B] { return [a, b]; }
  function first<T>(xs: T[]): T | undefined { return xs[0]; }
  function xOf<T extends Has>(a: T): i32 { return a.x; }
  function mapped<T, R>(xs: T[], fn: (a: T) => R): R[] { return xs.map(fn); }
  export function f(u: u8, p: { x: i32; y: i32 }): void {
    const a = id(u); const b = id<f32>(1); const c = pair(1, "a"); const d = first([1, 2]); const e = xOf(p); const g = mapped([1], (n) => n > 0); const h: f32 = id(1); const i: (a: i32) => i32 = id;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: u8 = [[ID:id@[0-9]+]]<u8>(u#{{[0-9]+}})
     // CHECK-NEXT: const b#{{[0-9]+}}: f32 = [[ID]]<f32>(1.0)
     // CHECK-NEXT: const c#{{[0-9]+}}: [i32, string] = pair@{{[0-9]+}}<i32, string>(1, "a")
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 | undefined = first@{{[0-9]+}}<i32>([1, 2])
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = xOf@{{[0-9]+}}<{ x: i32; y: i32 }>(p#{{[0-9]+}})
     // CHECK-NEXT: const g#{{[0-9]+}}: boolean[] = mapped@{{[0-9]+}}<i32, boolean>([1], lambda(lambda@{{[0-9]+}}))
     // CHECK-NEXT: const h#{{[0-9]+}}: f32 = [[ID]]<f32>(1.0)
     // CHECK-NEXT: const i#{{[0-9]+}}: (a: i32) => i32 = [[ID]]<i32>`,
  );
});

test("a type argument nothing determines is MT2005", () => {
  lowerRejected(`function make<T>(): T[] { return []; }
  export function f(): void {
    const a = make(); // @error MT2005 "the type argument T of make"
  }`);
});

test("a spread tuple is made after the arguments to its left", () => {
  const lowered = lowerSource(`function g(): i32 { return 1; } function t(): [i32, string] { return [1, ""]; }
  function h(a: i32, b: i32, c: string, d: i32): void {}
  export function f(u: [i32, string]): void { h(g(), ...t(), g()); h(1, ...u, 2); }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const [[A:tmp#[0-9]+]]: i32 = g@[[G:[0-9]+]]()
     // CHECK-NEXT: const [[T:tmp#[0-9]+]]: [i32, string] = t@{{[0-9]+}}()
     // CHECK-NEXT: => h@[[H:[0-9]+]]([[A]], [[T]].0, [[T]].1, g@[[G]]())
     // CHECK: h@[[H]](1, [[U:u#[0-9]+]].0, [[U]].1, 2)`,
  );
});

test("an argument left out whose parameter has no type says nothing more", () => {
  lowerRejected(`function g(a: i32, b?: Map<i32, i32>): void {} // @error MT1033
  function h(b: symbol | undefined): void {} // @error MT1033
  export function f(): void { g(1); h(undefined); }`);
});
