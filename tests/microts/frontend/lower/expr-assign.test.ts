// Assignments, compound assignments, `++` and `--`, and the places they write.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("a compound assignment keeps the type of its target", () => {
  const lowered = lowerSource(`export function f(a: i32, x: f32, s: string, b: boolean, u: u32): void {
    a += 1; a %= 4; a <<= 1; u >>>= 1; x /= 2; x **= 2; s += a; s += "!"; b &&= a > 1; b ||= false;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[A:a#[0-9]+]]: i32, let [[X:x#[0-9]+]]: f32, let [[S:s#[0-9]+]]: string, let [[B:b#[0-9]+]]: boolean, let [[U:u#[0-9]+]]: u32)
     // CHECK-NEXT: [[A]] += 1
     // CHECK-NEXT: [[A]] = num.imod([[A]], 4)
     // CHECK-NEXT: [[A]] <<= 1
     // CHECK-NEXT: [[U]] >>>= 1
     // CHECK-NEXT: [[X]] /= 2.0
     // CHECK-NEXT: [[X]] = math.pow([[X]], 2.0)
     // CHECK-NEXT: [[S]] ++= [[A]]
     // CHECK-NEXT: [[S]] ++= "!"
     // CHECK-NEXT: [[B]] &&= ([[A]] > 1)
     // CHECK-NEXT: [[B]] ||= false`,
  );
});

test("a postfix update yields the value before it, where that is used", () => {
  const lowered = lowerSource(`export function f(a: i32): i32 {
    a++; --a;
    const old = a++; const next = ++a; const c = a = 4;
    return c;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[A:a#[0-9]+]]: i32)
     // CHECK-NEXT: [[A]] += 1
     // CHECK-NEXT: [[A]] -= 1
     // CHECK-NEXT: const old#{{[0-9]+}}: i32 = seq {
     // CHECK-NEXT: const [[OLD:before#[0-9]+]]: i32 = [[A]]
     // CHECK-NEXT: [[A]] = ([[OLD]] + 1)
     // CHECK-NEXT: => [[OLD]]
     // CHECK-NEXT: }
     // CHECK-NEXT: const next#{{[0-9]+}}: i32 = [[A]] += 1
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 = [[A]] = 4`,
  );
});

test("a write whose result has another type is rejected", () => {
  lowerRejected(`export function f(a: i32, x: f32): void {
    a /= 2; // @error MT2003 "yields a float, and the target holds i32"
    a += x; // @error MT2007 "the target of \`+=\` holds i32 and the value is f32"
    a **= 2; // @error MT2012 "\`**\`"
  }`);
});

test("fields, elements and optional fields are places, and an index is evaluated once", () => {
  const lowered = lowerSource(`interface P { x: i32; y?: i32; }
  export function f(p: P, xs: i32[], i: i32, at: () => i32, ps: P[]): void {
    p.x = 1; p.x += 2; p.y ??= 4; xs[i] = 3; xs[i + 1]! += 2; xs[at()]!++; ps[at()]!.x += 1; p.y = undefined; xs.length = 0;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[P:p#[0-9]+]]: P, let [[XS:xs#[0-9]+]]: i32[], let [[I:i#[0-9]+]]: i32, let [[AT:at#[0-9]+]]: () => i32, let [[PS:ps#[0-9]+]]: P[])
     // CHECK-NEXT: [[P]].x = 1
     // CHECK-NEXT: [[P]].x += 2
     // CHECK-NEXT: [[P]].y ??= 4
     // CHECK-NEXT: [[XS]]{{\\[}}[[I]]] = 3
     // CHECK-NEXT: [[XS]]{{\\[}}[[I]] + 1] += 2
     // CHECK-NEXT: [[XS]]{{\\[}}[[AT]]()] += 1
     // CHECK-NEXT: narrow<some,assert>([[PS]]{{\\[}}[[AT]]()]).x += 1
     // CHECK-NEXT: [[P]].y = none
     // CHECK-NEXT: arr.clear([[XS]])`,
  );
});

test("a write to an accessor calls its setter, and the object is evaluated once", () => {
  const lowered = lowerSource(`class C { n: i32 = 0; get v(): i32 { return this.n; } set v(x: i32) { this.n = x; } }
  export function f(c: C, g: () => C): void { const a = (c.v = 3); g().v += 2; c.v++; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[C:c#[0-9]+]]: C, let [[G:g#[0-9]+]]: () => C)
     // CHECK-NEXT: const a#{{[0-9]+}}: i32 = seq {
     // CHECK-NEXT: const [[V:value#[0-9]+]]: i32 = 3
     // CHECK-NEXT: C.v@[[SET:[0-9]+]]([[C]], [[V]])
     // CHECK-NEXT: => [[V]]
     // CHECK-NEXT: }
     // CHECK-NEXT: seq {
     // CHECK-NEXT: const [[T:target#[0-9]+]]: C = [[G]]()
     // CHECK-NEXT: => C.v@[[SET]]([[T]], C.v@[[GET:[0-9]+]]([[T]]) + 2)
     // CHECK-NEXT: }
     // CHECK-NEXT: C.v@[[SET]]([[C]], C.v@[[GET]]([[C]]) + 1)`,
  );
});

test("a fresh object that is changed is stored, and one that is chosen is MT7031", () => {
  const lowered = lowerSource(`export function f(g: () => i32[]): void { g().push(3); }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const [[T:target#[0-9]+]]: i32[] = g#{{[0-9]+}}()
     // CHECK-NEXT: => arr.push([[T]], 3)`,
  );
  lowerRejected(`export function f(a: i32[], b: i32[], c: boolean): void {
    (c ? a : b).push(1); // @error MT7031 "chosen by c ? a : b"
  }`);
});

test("the target of a logical assignment is found once, and a getter runs once", () => {
  const lowered = lowerSource(`interface P { x?: i32; n: i32 }
  class C { private o?: i32; get v(): i32 | undefined { return this.o; } set v(x: i32 | undefined) { this.o = x; } }
  export function f(p: () => P, c: C): void { p().x ??= 1; p().n ||= 2; c.v ??= 3; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const [[A:target#[0-9]+]]: P = p#[[P:[0-9]+]]()
     // CHECK-NEXT: => [[A]].x ??= 1
     // CHECK: const [[B:target#[0-9]+]]: P = p#[[P]]()
     // CHECK-NEXT: => ([[B]].n !== 0) ? undefined : seq {
     // CHECK: const [[V:value#[0-9]+]]: i32 | undefined = C.v@[[GET:[0-9]+]]([[C:c#[0-9]+]])
     // CHECK-NEXT: => (isSome [[V]]) ? undefined : C.v@{{[0-9]+}}([[C]], coerce<some>(3))`,
  );
});

test("the length of an array can be set to zero and to nothing else", () => {
  const lowered = lowerSource(`export function f(xs: i32[]): i32 { return (xs["length"] = 0); }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: arr.clear(xs#{{[0-9]+}})\n// CHECK-NEXT: => 0`);
  lowerRejected(`export function f(xs: i32[], n: i32): void {
    xs.length = n; // @error MT2001 "an assignment to"
    xs.length += 0; // @error MT2001 "length"
    xs.length--; // @error MT2001 ""
  }`);
});
