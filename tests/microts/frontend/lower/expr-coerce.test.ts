// Conversions a position asks for, and the assertions of the source.
import { test } from "bun:test";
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
