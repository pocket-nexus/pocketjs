// Member and element access, and optional chains.
import { test } from "bun:test";
import { accepted, expectHir, lowerRejected, lowerSource } from "./kit.ts";

test("a member is a field, an element, a tuple field or a property of the library", () => {
  const lowered = lowerSource(`interface P { x: i32; }
  export function f(p: P, xs: i32[], s: string, t: [i32, string]): void {
    const a = p.x; const b = xs[0]; const c = xs[0]!; const d = xs.length; const e = s.length; const g = t[1]; const h = p["x"]; const i = s[0];
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = p#[[P:[0-9]+]].x
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 | undefined = xs#[[XS:[0-9]+]][0]
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 = narrow<some,assert>(xs#[[XS]][0])
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 = arr.length(xs#[[XS]])
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 = str.length(s#[[S:[0-9]+]])
     // CHECK-NEXT: const g#{{[0-9]+}}: string = t#{{[0-9]+}}.1
     // CHECK-NEXT: const h#{{[0-9]+}}: i32 = p#[[P]].x
     // CHECK-NEXT: const i#{{[0-9]+}}: string | undefined = str.at(s#[[S]], 0)`,
  );
});

test("a negative index finds no character", () => {
  const lowered = lowerSource(`export function f(s: string, i: i32): string | undefined { return s[i]; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const [[S:text#[0-9]+]]: string = s#{{[0-9]+}}
     // CHECK-NEXT: const [[I:at#[0-9]+]]: i32 = i#{{[0-9]+}}
     // CHECK-NEXT: => ([[I]] >= 0) ? str.at([[S]], [[I]]) : none`,
  );
});

test("a property every member of a union has is read from the union", () => {
  const lowered = lowerSource(`type U = { kind: "a"; v: i32; n: i32 } | { kind: "b"; v: i32 };
  export function f(u: U): void { const a = u.v; const b = u.kind; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = [[U:u#[0-9]+]].v
     // CHECK-NEXT: const b#{{[0-9]+}}: "a" | "b" = [[U]].kind`,
  );
});

test("a key from a closed set names one of the fields", () => {
  const lowered = lowerSource(`type K = "a" | "b"; interface R { a: i32; b: i32 }
  export function f(r: R, k: K, t: Record<K, i32>, n: i32): void { const a = r[k]; r[k] = 2; r[k] += 1; const b = t[k]; const c = r[n > 1 ? "a" : "b"]; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = [[R:r#[0-9]+]].{{\\[}}[[K:k#[0-9]+]]]
     // CHECK-NEXT: [[R]].{{\\[}}[[K]]] = 2
     // CHECK-NEXT: [[R]].{{\\[}}[[K]]] += 1
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 = t#{{[0-9]+}}.{{\\[}}[[K]]]
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 = [[R]].[(n#{{[0-9]+}} > 1) ? enum("a") : enum("b")]`,
  );
});

test("a key that is a name has the value of the name", () => {
  const lowered = lowerSource(`type K = "x" | "y"; type L = K | "z"; const M: K = "y";
  class C { k: K = "x"; set(): void { this.k = "y"; } }
  export function f(r: Record<K, i32>, p: { a: i32; b: string }, c: C, key: "a" | "b", l: L): void {
    let k: K = "x"; const a = r[k]; k = "y"; c.k = "x"; const b = r[c.k]; const d = r[M];
    const e = key === "a" ? p[key] : 0; const g = l === "z" ? 0 : r[l];
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: i32 = r#[[R:[0-9]+]].[k#{{[0-9]+}}]
     // CHECK: const b#{{[0-9]+}}: i32 = r#[[R]].[c#{{[0-9]+}}.k]
     // CHECK: const d#{{[0-9]+}}: i32 = r#[[R]].[M@{{[0-9]+}}]
     // CHECK: const e#{{[0-9]+}}: i32 = {{.*}} ? p#{{[0-9]+}}.a : 0
     // CHECK: const g#{{[0-9]+}}: i32 = {{.*}} ? 0 : r#[[R]].[narrow<subenum,flow>(l#{{[0-9]+}})]`,
  );
});

test("an index is an integer, and a key of an object is constant or from a closed set", () => {
  lowerRejected(`export function f(xs: i32[], i: f32, r: Record<string, i32>, p: { x: i32; y: i32 }, k: "x" | "y"): void { // @error MT1030
    const a = xs[i]; // @error MT2008 "the index is f32"
    const b = r["x"];
    const c: { x?: i32; y?: i32 } = { [k]: 4 }; // @error MT2002
    const d = p[k];
  }`);
});

test("an optional chain evaluates what is after ?. for a present value", () => {
  const lowered = lowerSource(`interface Q { z: i32; fn: (a: i32) => i32; } interface P { q?: Q; }
  export function f(p: P | undefined, xs: i32[] | undefined, g: (() => i32) | undefined, mk: () => P | undefined): void {
    const a = p?.q; const b = p?.q?.z; const c = xs?.[0]; const d = g?.(); const e = p?.q?.fn(1); const h = mk()?.q?.z ?? 3; xs?.push(1);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const a#{{[0-9]+}}: Q | undefined = optChain([[P:p#[0-9]+]], [[A:present#[0-9]+]]: P => [[A]].q)
     // CHECK-NEXT: const b#{{[0-9]+}}: i32 | undefined = optChain([[P]], [[B:present#[0-9]+]]: P => optChain([[B]].q, [[C:present#[0-9]+]]: Q => [[C]].z))
     // CHECK-NEXT: const c#{{[0-9]+}}: i32 | undefined = optChain([[XS:xs#[0-9]+]], [[D:present#[0-9]+]]: i32[] => [[D]][0])
     // CHECK-NEXT: const d#{{[0-9]+}}: i32 | undefined = optChain(g#{{[0-9]+}}, [[E:present#[0-9]+]]: () => i32 => [[E]]())
     // CHECK-NEXT: const e#{{[0-9]+}}: i32 | undefined = optChain([[P]], [[F:present#[0-9]+]]: P => optChain([[F]].q, [[G:present#[0-9]+]]: Q => [[G]].fn(1)))
     // CHECK-NEXT: const h#{{[0-9]+}}: i32 = optChain(mk#{{[0-9]+}}(), {{.*}}) ?? 3
     // CHECK-NEXT: optChain([[XS]], [[H:present#[0-9]+]]: i32[] => arr.push([[H]], 1))`,
  );
});

test("a quoted name is the property, and a quoted position the element", () => {
  const lowered = lowerSource(`class C { n: i32; constructor() { this["n"] = 1; } get v(): i32 { return this["n"]; } add(x: i32): void {} }
  export function f(c: C, xs: i32[], t: [i32, string]): void {
    c["add"](c["v"]);
    xs["push"](xs["length"]);
    c.add(t["0"]);
    const name = "length";
    c.add(xs[name] + t[name]);
  }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: C.add@[[ADD:[0-9]+]]([[C:c#[0-9]+]], C.v@{{[0-9]+}}([[C]]))
     // CHECK-NEXT: arr.push([[XS:xs#[0-9]+]], arr.length([[XS]]))
     // CHECK-NEXT: C.add@[[ADD]]([[C]], t#{{[0-9]+}}.0)
     // CHECK: C.add@[[ADD]]([[C]], arr.length([[XS]]) + 2)`,
  );
});

test("a number with a sign is the name of a property", () => {
  const lowered = lowerSource(`export function f(): void { const o = { [-1]: 2, [+2]: 3 }; const a = o[-1]; }`);
  accepted(lowered);
  expectHir(
    lowered.def("f"),
    `// CHECK: const o#[[O:[0-9]+]]: { "-1": i32; "2": i32 } = { "-1": 2, "2": 3 }
     // CHECK-NEXT: const a#{{[0-9]+}}: i32 = o#[[O]]["-1"]`,
  );
});
