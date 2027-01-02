// Conversions a position asks for, and the assertions of the source.
import { expect, test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("a value is converted to the type of its position", () => {
  const lowered = lowerSource(`type Mode = "on" | "off"; type More = "on" | "off" | "mid"; interface P { x: i32; y: i32 } interface X { readonly x: i32 }
  type A = { kind: "a"; v: i32 }; type U = { kind: "a"; v: i32 } | { kind: "b"; s: string };
  export function f(m: Mode, p: P, a: A, n: i32): void {
    const b: More = m; const c: string = m; const d: X = p; const e: U = a; const g: i32 | undefined = n;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const b#{{[0-9]+}}: More = coerce<enum-widen>([[M:m#[0-9]+]])
     // CHECK-NEXT: const c#{{[0-9]+}}: string = coerce<enum-to-str>([[M]])
     // CHECK-NEXT: const d#{{[0-9]+}}: X = coerce<widen-object>(p#{{[0-9]+}})
     // CHECK-NEXT: const e#{{[0-9]+}}: U = coerce<variant-to-union>(a#{{[0-9]+}})
     // CHECK-NEXT: const g#{{[0-9]+}}: i32 | undefined = coerce<some>(n#{{[0-9]+}})`,
  );
});

test("a function of fewer parameters or another result is called by an adapter", () => {
  const lowered = lowerSource(`export function f(fn: () => i32): void { const g: () => void = fn; const h: (q: i32) => i32 = fn; }`);
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: const [[A:callee#[0-9]+]]: () => i32 = fn#{{[0-9]+}}
     // CHECK-NEXT: => lambda([[VOID:adapter@[0-9]+]])
     // CHECK: const [[B:callee#[0-9]+]]: () => i32 = fn#{{[0-9]+}}
     // CHECK-NEXT: => lambda([[ARG:adapter@[0-9]+]])
     // CHECK: lambda [[VOID]](): void
     // CHECK-NEXT: [[A]]()
     // CHECK: lambda [[ARG]](arg0#{{[0-9]+}}: i32): i32
     // CHECK-NEXT: return [[B]]()`,
  );
});

test("an instance of a class as an interface with methods is MT2004", () => {
  lowerRejected(`class Dog { name: string = "d"; describe(): string { return this.name; } }
  interface Describable { describe(): string; }
  export function f(d: Dog): Describable { return d; } // @error MT2004 "an instance of Dog, and Describable calls its method describe"`);
});

test("an assertion narrows, converts a constant, or does nothing", () => {
  const lowered = lowerSource(`type U = { kind: "a"; v: i32 } | { kind: "b"; s: string };
  export function f(o: i32 | undefined, u: U, n: i32): void {
    const a = o!; const b = o as i32; const c = u as Extract<U, { kind: "a" }>; const d = 1 as f32; const e = { x: 1 } satisfies { x: i32 }; const g = n as i32 | undefined; const h = n!;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = narrow<some,assert>([[O:o#[0-9]+]])
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 = narrow<some,assert>([[O]])
     // CHECK-NEXT: const c#{{[0-9]+}}: { kind: "a"; v: i32 } = narrow<variant,assert>(u#{{[0-9]+}})
     // CHECK-NEXT: const d#{{[0-9]+}}: f32 = 1.0
     // CHECK-NEXT: const e#{{[0-9]+}}: { x: i32 } = { x: 1 }
     // CHECK-NEXT: const g#{{[0-9]+}}: i32 | undefined = coerce<some>([[N:n#[0-9]+]])
     // CHECK-NEXT: const h#{{[0-9]+}}: i32 = [[N]]`,
  );
});

const TWO_CLASSES = `class A { constructor(public n: i32) {} f(): i32 { return 1; } }
  class B { constructor(public n: i32) {} f(): i32 { return 2; } }`;

test("an instance of a class at the type of another class is MT2016, at each conversion", () => {
  lowerRejected(`${TWO_CLASSES}
  interface Has { a: A }
  class Box<T> { constructor(public v: T) {} }
  const take = (a: A): i32 => a.f(); const call = (f: (a: A) => i32): i32 => f(new A(1)); const ofB = (b: B): i32 => b.f();
  export function f(b: B, bs: B[], o: B | undefined, box: Box<B>): A {
    const a: A = b; // @error MT2016 "a value of class B is stored at type A"
    const c: A[] = [b]; // @error MT2016 "a value of class B is stored at type A"
    const d: A[] = bs; // @error MT2016 "a value of class B is stored at type A"
    const e: A | undefined = o; // @error MT2016 "a value of class B is stored at type A"
    const g: Has = { a: b }; // @error MT2016 "a value of class B is stored at type A"
    const h: Box<A> = box; // @error MT2016 "a value of class B is stored at type A"
    const i: [A, i32] = [b, 1]; // @error MT2016 "a value of class B is stored at type A"
    take(b); // @error MT2016 "a value of class B is stored at type A"
    call(ofB); // @error MT2016 "a value of class A is stored at type B"
    let j = new A(1); j = b; // @error MT2016 "a value of class B is stored at type A"
    return b; // @error MT2016 "a value of class B is stored at type A"
  }`);
});

test("a record at the type of a class is MT2016", () => {
  lowerRejected(`${TWO_CLASSES}
  interface Like { n: i32; f: () => i32 }
  export function f(like: Like): void {
    const a: A = { n: 1, f: () => 2 }; // @error MT2016 "an object literal is stored at type A, which is a class"
    const b: A = like; // @error MT2016 "a value of type Like is stored at type A"
  }`);
});

test("two classes of one name are told apart", () => {
  const { diagnostics } = lowerSource({
    "main.ts": `import { make } from "./other"; class A { f(): string { return "1"; } } export const a: A = make();`,
    "other.ts": `class A { f(): string { return "2"; } } export const make = (): A => new A();`,
  });
  expect(diagnostics.map(({ code, message, notes }) => ({ code, message, notes }))).toEqual([
    { code: "MT2016", message: "a value of class A is stored at type A", notes: ["A is the name of two declarations"] },
  ]);
});

test("an instance converts to a record with some of its properties", () => {
  const lowered = lowerSource(`${TWO_CLASSES}
  export function f(a: A): { n: i32 } { return a; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: return coerce<widen-object>(a#{{[0-9]+}})`);
});

test("a readonly field with a literal value is the discriminant of a union of classes", () => {
  const lowered = lowerSource(`class C { readonly kind = "c"; constructor(public r: i32) {} area(): i32 { return this.r; } }
  class S { readonly kind = "s"; constructor(public r: i32) {} area(): i32 { return -this.r; } }
  export function f(u: C | S): i32 { return u.kind === "c" ? u.area() : u.r; }
  export function g(c: C): string { let k = c.kind; k = "other"; return k; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: C.area@`);
  expectHir(lowered.def("g"), `// CHECK: let k#{{[0-9]+}}: string = coerce<enum-to-str>(`);
  lowerRejected(`class C { readonly v = 1; f(): void {} } class S { readonly v = 2; f(): void {} }
  export function f(u: C | S): void {} // @error MT1032 "no common property with a literal type"`);
});

test("a part of a literal set that is a part of another set converts to it", () => {
  const lowered = lowerSource(`type A = "x" | "y" | "z"; export function f(a: A): "x" | "no" { if (a !== "x") return "no"; return a; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: return coerce<enum-widen>(narrow<subenum,flow>(a#{{[0-9]+}}))`);
});

test("`satisfies` with an open set of keys gives the numbers of the literal their type", () => {
  const lowered = lowerSource(`export function f(): void { const o = { a: 1, b: 2 } satisfies Record<string, f64>; const p = { a: [1] } satisfies { [key: string]: f64[] }; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const o#{{[0-9]+}}: { a: f64; b: f64 } = { a: 1.0, b: 2.0 }
     // CHECK-NEXT: const p#{{[0-9]+}}: { a: f64[] } = { a: [1.0] }`,
  );
});
