// The type that several values have in common, and values whose type their position decides:
// literals of objects, rounded numbers, values of a type parameter.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("the literals of a choice and of an array are joined part by part", () => {
  const lowered = lowerSource(`export function f(c: boolean, n: f64): void {
    const a = [{ w: 1 }, { w: 2.5 }];
    const b = c ? { w: 1, at: { x: 1 } } : { w: n, at: { x: 0.5 } };
    const d = [[1], [2.5]];
    const e = [{ a: 1, b: "x" }, { a: 2 }];
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: { w: f64 }[] = [{ w: 1.0 }, { w: 2.5 }]
     // CHECK-NEXT: const b#{{[0-9]+}}: { w: f64; at: { x: f64 } } = c#0 ? { w: 1.0, at: { x: 1.0 } } : { w: n#1, at: { x: 0.5 } }
     // CHECK-NEXT: const d#{{[0-9]+}}: f64[][] = {{\\[\\[}}1.0], [2.5]]
     // CHECK-NEXT: const e#{{[0-9]+}}: { a: i32; b?: string }[] = [{ a: 1, b: coerce<some>("x") }, { a: 2 }]`,
  );
});

test("a number beside a boolean is not tested for its truth", () => {
  const lowered = lowerSource(`export function f(a: boolean, b: boolean, o: boolean | undefined): void {
    const p = a ? b : b ? 1 : 2;
    const q = o ?? (b ? 1 : 2);
    const r = a || (b ? 1 : 2);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const p#{{[0-9]+}}: false | true | 1 | 2 = a#0 ? coerce<enum-widen>(b#1) : (b#1 ? enum(1) : enum(2))
     // CHECK-NEXT: const q#{{[0-9]+}}: false | true | 1 | 2 = coerce<map-option>(o#2) ?? (b#1 ? enum(1) : enum(2))
     // CHECK-NEXT: const r#{{[0-9]+}}: true | 1 | 2 = a#0 ? enum(true) : (b#1 ? enum(1) : enum(2))`,
  );
  lowerRejected(`export function f(a: boolean, b: boolean): void {
    const xs = [a, b ? 1 : 2]; // @error MT2008 "the values have the types boolean and i32"
  }`);
});

test("a rounded number takes the integer type of the operand beside it", () => {
  const lowered = lowerSource(`export function f(x: f64, n: i32, b: u8): void {
    const a = n + Math.floor(x);
    const c = Math.round(x) === n;
    const d: i32 = -Math.floor(x) * 2 + 1;
    const e = Math.min(n, Math.ceil(x), 3);
    const g = Math.floor(x) * 2;
    const h = Math.floor(x) / n;
    n += Math.trunc(x);
    const i = b > Math.floor(x);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = n#1 + num.floorToInt(x#0)
     // CHECK-NEXT: const c#{{[0-9]+}}: boolean = num.roundToInt(x#0) === n#1
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 = ((-num.floorToInt(x#0)) * 2) + 1
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = num.min(num.min(n#1, num.ceilToInt(x#0)), 3)
     // CHECK-NEXT: const g#{{[0-9]+}}: f64 = math.floor(x#0) * 2.0
     // CHECK-NEXT: const h#{{[0-9]+}}: f64 = math.floor(x#0) / coerce<int-to-float>(n#1)
     // CHECK-NEXT: n#1 += num.truncToInt(x#0)
     // CHECK-NEXT: const i#{{[0-9]+}}: boolean = b#2 > num.cast(math.floor(x#0))`,
  );
  lowerRejected(`export function f(x: f64, n: i32): void {
    const a = n + (Math.floor(x) + 0.5); // @error MT2007 "the operands of \`+\` are i32 and f64"
    const b = n + (Math.floor(x) + x); // @error MT2007 "the operands of \`+\` are i32 and f64"
  }`);
});

test("a value of a type parameter is one of its constraint", () => {
  const lowered = lowerSource(`interface Named { name: string }
    function show(x: Named): string { return x.name; }
    export function f<T extends Named>(x: T, xs: T[], o: T | undefined): Named {
      show(x); const all: Named[] = xs; const some: Named | undefined = o; const same: T | undefined = x;
      return x;
    }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: show@{{[0-9]+}}(coerce<to-constraint>([[X:x#[0-9]+]]))
     // CHECK-NEXT: const all#{{[0-9]+}}: Named[] = coerce<map-array>(xs#{{[0-9]+}})
     // CHECK-NEXT: const some#{{[0-9]+}}: Named | undefined = coerce<map-option>(o#{{[0-9]+}})
     // CHECK-NEXT: const same#{{[0-9]+}}: T@{{[0-9]+}} | undefined = coerce<some>([[X]])
     // CHECK-NEXT: return coerce<to-constraint>([[X]])`,
  );
});

test("a constant shift stays below the width of its operand", () => {
  lowerRejected(`export function f(a: u8, b: i32, c: u64): void {
    const d = a << 8; // @error MT2012 "a shift by 8 of a value of type u8, which has 8 bits"
    const e = b >> 32; // @error MT2012 "a shift by 32"
    a <<= 9; // @error MT2012 "a shift by 9"
    const g = [a << 7, a >> 7]; const h = [b << 31]; const i = [c >>> 63];
  }`);
});

test("an operand that never runs is checked and dropped", () => {
  const lowered = lowerSource(`function side(): i32 { return 1; }
  export function f(n: i32, xs: i32[]): i32 { n ??= side(); return n ?? side(); }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: {{^  }}n#0\n// CHECK-NEXT: return n#0`);
  lowerRejected(`export function f(n: i32, o: { v: i32 }): i32 {
    n ??= eval("1"); // @error MT2001 "eval"
    o.v ??= eval("2"); // @error MT2001 "eval"
    return n ?? eval("3"); // @error MT2001 "eval"
  }`);
});

test("a predicate that answers with an absent value says no", () => {
  const lowered = lowerSource(`export function f(xs: { on?: boolean; tags?: i32[] }[]): void {
    const a = xs.filter((x) => x.on);
    const b = xs.some((x) => x.tags);
  }`);
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: return optChain(x#{{[0-9]+}}.on, present#{{[0-9]+}}: boolean => present#{{[0-9]+}}) ?? false
     // CHECK: return isSome x#{{[0-9]+}}.tags`,
  );
});

test("an empty array takes the type of the elements beside it", () => {
  const lowered = lowerSource(`export function f(): void { const a = [[1], []]; const b = [[], [2.5]]; const c = [{ xs: [] }, { xs: [1] }]; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32[][] = {{\\[\\[}}1], []]
     // CHECK-NEXT: const b#{{[0-9]+}}: f64[][] = {{\\[\\[}}], [2.5]]
     // CHECK-NEXT: const c#{{[0-9]+}}: { xs: i32[] }[] = [{ xs: [] }, { xs: [1] }]`,
  );
});
