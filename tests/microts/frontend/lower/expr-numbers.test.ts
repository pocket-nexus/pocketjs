// Number literals, constant expressions, and the operators of numbers.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("a constant has the type of its position, and i32 or f64 where there is none", () => {
  const lowered = lowerSource(`
    export const a: u8 = 255; export const b: f32 = 1; export const c = 1; export const d = 1.5;
    export const e: i8 = -128; export const g: Ms = 16; export const h: i32 | undefined = 3;
    export const k: u32 = 1 << 4; export const m: f64 = 2 ** 10; export const n: i64 = 9007199254740993;`);
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: init a@{{[0-9]+}} = 255
     // CHECK-NEXT: init b@{{[0-9]+}} = 1.0
     // CHECK-NEXT: init c@{{[0-9]+}} = 1
     // CHECK-NEXT: init d@{{[0-9]+}} = 1.5
     // CHECK-NEXT: init e@{{[0-9]+}} = -128
     // CHECK-NEXT: init g@{{[0-9]+}} = 16.0
     // CHECK-NEXT: init h@{{[0-9]+}} = coerce<some>(3)
     // CHECK-NEXT: init k@{{[0-9]+}} = 16
     // CHECK-NEXT: init m@{{[0-9]+}} = 1024.0
     // CHECK-NEXT: init n@{{[0-9]+}} = 9007199254740993
     // CHECK: const c@{{[0-9]+}}: i32
     // CHECK: const d@{{[0-9]+}}: f64`,
  );
});

test("a constant its type does not hold is MT2006", () => {
  lowerRejected(`export const a: u8 = 256; // @error MT2006 "256"
    export const b: i32 = 0.5; // @error MT2006 "0.5 has a fraction"
    export const c: i8 = -129; // @error MT2006 "-129"
    export const d: u32 = -1; // @error MT2006 "-1"
    export const e: u8 = 200 + 100; // @error MT2006 "200 + 100"
    export function f(n: i32): i32 { return n + 0.5; } // @error MT2006 "0.5 has a fraction"`);
});

test("a constant operand takes the type of the other, and a division of integers yields f64", () => {
  const lowered = lowerSource(`export function f(a: u8, x: f32, n: i32): void {
    const p = a + 1; const q = 1 + a; const r = x * 2; const s = n / 2; const t = n / n;
    const u = x / 2; const v = (1 + 2) * x; const w = n % 2; const y = x % 2; const z = x ** 2;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[A:a#[0-9]+]]: u8, let [[X:x#[0-9]+]]: f32, let [[N:n#[0-9]+]]: i32)
     // CHECK-NEXT: const p#{{[0-9]+}}: u8 = [[A]] + 1
     // CHECK-NEXT: const q#{{[0-9]+}}: u8 = 1 + [[A]]
     // CHECK-NEXT: const r#{{[0-9]+}}: f32 = [[X]] * 2.0
     // CHECK-NEXT: const s#{{[0-9]+}}: f64 = coerce<int-to-float>([[N]]) / 2.0
     // CHECK-NEXT: const t#{{[0-9]+}}: f64 = coerce<int-to-float>([[N]]) / coerce<int-to-float>([[N]])
     // CHECK-NEXT: const u#{{[0-9]+}}: f32 = [[X]] / 2.0
     // CHECK-NEXT: const v#{{[0-9]+}}: f32 = 3.0 * [[X]]
     // CHECK-NEXT: const w#{{[0-9]+}}: i32 = num.imod([[N]], 2)
     // CHECK-NEXT: const y#{{[0-9]+}}: f32 = [[X]] % 2.0
     // CHECK-NEXT: const z#{{[0-9]+}}: f32 = math.pow([[X]], 2.0)`,
  );
});

test("operands of two number types are MT2007, and the help names the conversion", () => {
  const { diagnostics } = lowerRejected(`export function f(a: i32, x: f32, b: u8): void {
    const p = a + x; // @error MT2007 "the operands of \`+\` are i32 and f32"
    const q = a < b; // @error MT2007 "the operands of \`<\` are i32 and u8"
    const r = a === b; // @error MT2007 "the operands of \`===\` are i32 and u8"
    const s = a * (x + 1); // @error MT2007 "the operands of \`*\` are i32 and f32"
  }`);
  expectHir(diagnostics.map(({ help }) => help ?? "").join("\n"), `// CHECK: \`f32(…)\`\n// CHECK-NEXT: \`i32(…)\`\n// CHECK-NEXT: \`i32(…)\`\n// CHECK-NEXT: \`f32(…)\``);
});

test("the operators of bits take integers", () => {
  const lowered = lowerSource(`export function f(a: i32, u: u32): void {
    const p = a & ~4; const q = u >>> 1; const r = a << 2; const s = a >> 1; const t = ~a; const v = a | 1; const w = -a; const y = +a;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: f@{{[0-9]+}}(let [[A:a#[0-9]+]]: i32, let [[U:u#[0-9]+]]: u32)
     // CHECK-NEXT: const p#{{[0-9]+}}: i32 = [[A]] & -5
     // CHECK-NEXT: const q#{{[0-9]+}}: u32 = [[U]] >>> 1
     // CHECK-NEXT: const r#{{[0-9]+}}: i32 = [[A]] << 2
     // CHECK-NEXT: const s#{{[0-9]+}}: i32 = [[A]] >> 1
     // CHECK-NEXT: const t#{{[0-9]+}}: i32 = ~[[A]]
     // CHECK-NEXT: const v#{{[0-9]+}}: i32 = [[A]] | 1
     // CHECK-NEXT: const w#{{[0-9]+}}: i32 = -[[A]]
     // CHECK-NEXT: const y#{{[0-9]+}}: i32 = [[A]]`,
  );
  lowerRejected(`export function f(a: i32, x: f32): void {
    const p = a >>> 1; // @error MT2015 "the left operand is i32"
    const q = x & 1; // @error MT2012 "\`&\` takes integers"
    const r = ~x; // @error MT2012 "\`~\` takes an integer"
    const s = a ** 2; // @error MT2012 "\`**\` takes floats"
  }`);
});

test("a length is computed with at the type it is stored in", () => {
  const lowered = lowerSource(`export function f(n: f32, w: Px, d: Deg): void {
    const a: Px = n; const b = w + 1; const c: Px = w * 2; const e: Deg = -d;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: Px = coerce<newtype-wrap>(n#{{[0-9]+}})
     // CHECK-NEXT: const b#{{[0-9]+}}: f32 = coerce<newtype-unwrap>(w#{{[0-9]+}}) + 1.0
     // CHECK-NEXT: const c#{{[0-9]+}}: Px = coerce<newtype-wrap>(coerce<newtype-unwrap>(w#{{[0-9]+}}) * 2.0)
     // CHECK-NEXT: const e#{{[0-9]+}}: Deg = coerce<newtype-wrap>(-coerce<newtype-unwrap>(d#{{[0-9]+}}))`,
  );
});

test("the conversion functions and the whole division are intrinsics, by their declaration and not their name", () => {
  const lowered = lowerSource(`import { i32 as int, f32 as single, idiv, clamp, equals } from "@pocketjs/framework/solid/std";
  function imod(a: i32): i32 { return a; }
  export function f(n: i32, x: f64): void {
    const a = int(x); const b = single(n); const c = single(2); const d = idiv(n, 2); const e = clamp(n, 0, 10); const g = imod(n); const h = equals({ x: 1 }, { x: 1 });
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = num.cast(x#{{[0-9]+}})
     // CHECK-NEXT: const b#{{[0-9]+}}: f32 = num.cast(n#[[N:[0-9]+]])
     // CHECK-NEXT: const c#{{[0-9]+}}: f32 = 2.0
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 = num.idiv(n#[[N]], 2)
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = num.clamp(n#[[N]], 0, 10)
     // CHECK-NEXT: const g#{{[0-9]+}}: i32 = imod@{{[0-9]+}}(n#[[N]])
     // CHECK-NEXT: const h#{{[0-9]+}}: boolean = val.equals({ x: 1 }, { x: 1 })`,
  );
});

// A question to the type checker for each part of the chain takes cubic time: more than a minute.
test("a chain of two thousand operands", () => {
  const chain = (operand: string, count: number): string => Array.from({ length: count }, () => operand).join(" + ");
  accepted(lowerSource(`export function sum(a: i32): i32 { return ${chain("a", 2000)}; }
  export function text(s: string): string { return ${chain("s", 1000)}; }`));
}, 30_000);
