// The library of JavaScript: arrays, strings, numbers, `Math` and `console`.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("the methods of arrays are intrinsics, and a callback has the parameters it uses", () => {
  const lowered = lowerSource(`interface P { x: i32 }
  export function f(xs: i32[], ps: P[], s: string): void {
    xs.push(1); const n = xs.push(1, 2); const a = xs.map((x, i) => x + i); const b = ps.filter((p) => p.x > 1); const c = ps.find((p) => p.x === 1);
    xs.sort((a, b) => a - b); const d = xs.includes(2); const e = xs.reduce((s, x) => s + x, 0); xs.splice(1, 1);
    const g = new Array<i32>(3).fill(0); const h = Array.from({ length: 3 }, (_, i) => i * 2); const k: string[] = []; k.push(...s);
  }`);
  accepted(lowered);
  expectHir(
    lowered.text,
    `// CHECK: arr.push([[XS:xs#[0-9]+]], 1)
     // CHECK-NEXT: const n#{{[0-9]+}}: i32 = seq {
     // CHECK-NEXT: arr.push([[XS]], 1)
     // CHECK-NEXT: arr.push([[XS]], 2)
     // CHECK-NEXT: => arr.length([[XS]])
     // CHECK-NEXT: }
     // CHECK-NEXT: const a#{{[0-9]+}}: i32[] = arr.map([[XS]], lambda([[MAP:lambda@[0-9]+]]))
     // CHECK-NEXT: const b#{{[0-9]+}}: P[] = arr.filter([[PS:ps#[0-9]+]], lambda([[FILTER:lambda@[0-9]+]]))
     // CHECK-NEXT: const c#{{[0-9]+}}: P | undefined = arr.find([[PS]], lambda(lambda@{{[0-9]+}}))
     // CHECK-NEXT: arr.sort([[XS]], lambda(lambda@{{[0-9]+}}))
     // CHECK-NEXT: const d#{{[0-9]+}}: boolean = arr.includes([[XS]], 2)
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = arr.reduce([[XS]], lambda([[SUM:lambda@[0-9]+]]), 0)
     // CHECK-NEXT: arr.removeRange([[XS]], 1, 1)
     // CHECK-NEXT: const g#{{[0-9]+}}: i32[] = arr.filledShared(3, 0)
     // CHECK-NEXT: const h#{{[0-9]+}}: i32[] = arr.generate(3, lambda(lambda@{{[0-9]+}}))
     // CHECK: arr.splice([[K:k#[0-9]+]], arr.length([[K]]), 0, [...str.chars(s#{{[0-9]+}})])
     // CHECK: lambda [[MAP]](let x#{{[0-9]+}}: i32, let i#{{[0-9]+}}: i32): i32
     // CHECK: lambda [[FILTER]](let p#{{[0-9]+}}: P): boolean
     // CHECK: lambda [[SUM]](let s#{{[0-9]+}}: i32, let x#{{[0-9]+}}: i32): i32`,
  );
});

test("the methods of strings are intrinsics", () => {
  const lowered = lowerSource(`export function f(s: string): void {
    const a = s.slice(1); const b = s.split(","); const c = s.charCodeAt(0); const d = s.toUpperCase(); const e = s.indexOf("a", 1);
    const g = String.fromCharCode(65, 66); const h = s.at(-1); const i = s.trim().length;
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: string = str.slice([[S:s#[0-9]+]], 1)
     // CHECK-NEXT: const b#{{[0-9]+}}: string[] = str.split([[S]], ",")
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 = str.charCodeAt([[S]], 0)
     // CHECK-NEXT: const d#{{[0-9]+}}: string = str.toUpperCase([[S]])
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = str.indexOf([[S]], "a", 1)
     // CHECK-NEXT: const g#{{[0-9]+}}: string = \`\${str.fromCharCode(65)}\${str.fromCharCode(66)}\`
     // CHECK-NEXT: const h#{{[0-9]+}}: string | undefined = str.at([[S]], -1)
     // CHECK-NEXT: const i#{{[0-9]+}}: i32 = str.length(str.trim([[S]]))`,
  );
});

test("numbers, conversions and Math", () => {
  const lowered = lowerSource(`export function f(n: i32, x: f64, y: f32, s: string): void {
    const a = n.toString(); const b = x.toFixed(2); const c = n.toString(16); const d = Number(s); const e = parseInt(s); const g = Number.isNaN(x); const h = Boolean(n); const i = Infinity;
    const j = Math.abs(n); const k = Math.max(1, n, 3); const l = Math.floor(x); const m = Math.floor(n); const o = Math.sqrt(y); const p = Math.PI; const q = Math.random();
    console.log("a", n);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: string = \`\${[[N:n#[0-9]+]]}\`
     // CHECK-NEXT: const b#{{[0-9]+}}: string = num.toFixed([[X:x#[0-9]+]], 2)
     // CHECK-NEXT: const c#{{[0-9]+}}: string = num.toStringRadix([[N]], 16)
     // CHECK-NEXT: const d#{{[0-9]+}}: f64 = num.fromString([[S:s#[0-9]+]])
     // CHECK-NEXT: const e#{{[0-9]+}}: f64 = num.parseInt([[S]])
     // CHECK-NEXT: const g#{{[0-9]+}}: boolean = num.isNaN([[X]])
     // CHECK-NEXT: const h#{{[0-9]+}}: boolean = [[N]] !== 0
     // CHECK-NEXT: const i#{{[0-9]+}}: f64 = Infinity
     // CHECK-NEXT: const j#{{[0-9]+}}: i32 = num.abs([[N]])
     // CHECK-NEXT: const k#{{[0-9]+}}: i32 = num.max(num.max(1, [[N]]), 3)
     // CHECK-NEXT: const l#{{[0-9]+}}: f64 = math.floor([[X]])
     // CHECK-NEXT: const m#{{[0-9]+}}: i32 = [[N]]
     // CHECK-NEXT: const o#{{[0-9]+}}: f32 = math.sqrt(y#{{[0-9]+}})
     // CHECK-NEXT: const p#{{[0-9]+}}: f64 = 3.141592653589793
     // CHECK-NEXT: const q#{{[0-9]+}}: f64 = host.random()
     // CHECK-NEXT: host.log("a", [[N]])`,
  );
});

test("a member is found by its declaration: a field with the name of a method is a field", () => {
  const lowered = lowerSource(`interface Stack { push: (a: i32) => void; length: i32 }
  export function f(s: Stack): i32 { s.push(1); return s.length; }`);
  accepted(lowered);
  expectHir(lowered.def("f"), `// CHECK: [[S:s#[0-9]+]].push(1)\n// CHECK-NEXT: return [[S]].length`);
});

test("a member without an intrinsic is named, with what to write instead", () => {
  const { diagnostics } = lowerRejected(`export function f(a: i32[], s: string, n: i32, x: f64): void {
    const b = a.entries(); // @error MT2001 "the method \`entries\` of an array"
    const c = s.match("a"); // @error MT2001 "the method \`match\` of a string"
    const d = x.toPrecision(3); // @error MT2001 "the method \`toPrecision\` of a number"
    const e = Math.clz32(n); // @error MT2001 "\`Math.clz32\`"
    const g = Math.sqrt(n); // @error MT2007 "\`Math.sqrt\` takes a float"
    const h = Math.max(n, x); // @error MT2007 "the arguments are i32 and f64"
    const i = a.reduce((p, q) => p + q); // @error MT2001 "without an initial value"
  }`);
  expectHir(diagnostics.map(({ help }) => help ?? "-").join("\n"), `// CHECK: forEach\n// CHECK-NEXT: \`includes\`\n// CHECK-NEXT: \`toFixed\`\n// CHECK-NEXT: count the bits\n// CHECK-NEXT: f64(\n// CHECK-NEXT: \`f64(…)\`\n// CHECK-NEXT: second argument`);
});

test("the help for a name without an intrinsic says what to write in its place", () => {
  const { diagnostics } = lowerRejected(`export function f(n: i32, x: f64, b: boolean, u: i32 | undefined): void {
    const a = Math.log1p(x); // @error MT2001 "\`Math.log1p\`"
    const c = Math.sinh(x); // @error MT2001 "\`Math.sinh\`"
    const d = Object.is(n, 2); // @error MT2001 "\`Object.is\`"
    const e = Number.isSafeInteger(x); // @error MT2001 "\`Number.isSafeInteger\`"
    const g = new Date().getTime(); // @error MT2001 "getTime"
    const h = /a+/.test("caat"); // @error MT2001 "/a+/.test"
    const i = +b; // @error MT2001 "\`+\` before a value of type boolean"
    const j = "hello".slice(1, u); // @error MT2007 "i32 | undefined"
    const k = Math.imul(x, 7919); // @error MT2012 "integers"
    const l = n * 0.5; // @error MT2006 "0.5"
    const m = n === x; // @error MT2007 "i32 and f64"
  }`);
  expectHir(
    diagnostics.map(({ help }) => help ?? "-").join("\n"),
    `// CHECK: write \`Math.log(1 + x)\`
     // CHECK-NEXT: write \`(Math.exp(x) - Math.exp(-x)) / 2\`
     // CHECK-NEXT: compare with \`===\`
     // CHECK-NEXT: use \`Number.isInteger\`
     // CHECK-NEXT: use \`Date.now()\`
     // CHECK-NEXT: \`includes\`
     // CHECK-NEXT: \`Number(…)\`
     // CHECK-NEXT: \`u ?? …\`
     // CHECK-NEXT: convert the arguments: \`i32(…)\`
     // CHECK-NEXT: \`f64(…)\`
     // CHECK-NEXT: \`f64(…)\``,
  );
});

test("the text of a boolean is an intrinsic", () => {
  accepted(lowerSource(`export function f(b: boolean): string { return b.toString(); }`));
});

test("`equals` compares at the type its arguments have in common", () => {
  const lowered = lowerSource(`import { equals } from "@pocketjs/framework/solid/std"; type S = { kind: "n" } | { kind: "d"; x: i32 };
  export function f(d: S, o: i32 | undefined, ys: i32[]): void {
    const n: S = { kind: "n" }; const a = equals(n, d); const p: i32 | undefined = 1; const b = equals(p, o); const c = equals([], ys); const e = equals(1, o);
  }`);
  accepted(lowered);
  // A test before the call says nothing about the second argument, so neither has a `narrow`.
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: boolean = val.equals(n#{{[0-9]+}}, d#{{[0-9]+}})
     // CHECK: const b#{{[0-9]+}}: boolean = val.equals(p#{{[0-9]+}}, [[O:o#[0-9]+]])
     // CHECK-NEXT: const c#{{[0-9]+}}: boolean = val.equals([], ys#{{[0-9]+}})
     // CHECK-NEXT: const e#{{[0-9]+}}: boolean = val.equals(coerce<some>(1), [[O]])`,
  );
});
