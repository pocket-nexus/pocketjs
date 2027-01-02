// What a callee uses under two names, function values that return places, comparators, and
// the texts of the diagnostics.

import { describe, expect, test } from "bun:test";
import { analyse } from "./alias-kit.ts";

const TYPES = "interface P { n: i32 } interface Box { v: P } interface Two { a: P; b: P } const keep: Box = { v: { n: 0 } }; ";

/** The first line of the source is line 1. */
function program(...lines: readonly string[]): ReturnType<typeof analyse> {
  return analyse(TYPES + lines.join("\n"));
}

describe("a method gets an element of its own object", () => {
  const world = (...members: readonly string[]): string => `class World { w: i32 = 2; count: i32 = 0; readonly at: P = { n: 1 }; items: P[] = [{ n: 1 }, { n: 2 }]; ${members.join(" ")} } export function main(): i32 { const world = new World(); world.all(); return world.items[0]!.n; }`;
  const all = "all(): void { for (const x of this.items) this.one(x); }";

  test.each([
    ["it reads a number of the object", "one(x: P): void { x.n += this.w; }"],
    ["it reads another object", "one(x: P): void { x.n += this.at.n; }"],
    ["it writes a field of the object", "one(x: P): void { x.n += 1; this.count += 1; }"],
    ["it reads the length of the array", "one(x: P): void { x.n = this.items.length; }"],
    ["it calls a method that does", "one(x: P): void { x.n += this.weight(); } weight(): i32 { return this.w; }"],
    ["it only reads the element", "one(x: P): void { this.count += x.n; }"],
  ])("%s", (_, one) => {
    const a = program(world(one, all));
    expect(a.errors).toEqual([]);
  });

  test.each([
    ["it reads the element", "one(x: P): void { x.n += this.items[1]!.n; }"],
    ["it reads all elements in a method that it calls", "one(x: P): void { x.n += this.sum(); } sum(): i32 { let s: i32 = 0; for (const { n } of this.items) s += n; return s; }"],
    ["it replaces the array", "one(x: P): void { x.n = 0; this.items = []; }"],
    ["it removes an element", "one(x: P): void { x.n = 0; this.items.pop(); }"],
  ])("rejected: %s", (_, one) => {
    const a = program(world(one, "all(): void { const x = this.items[1]!; this.one(x); }"));
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 1: this.one\(x\)/)]);
  });

  test("the callee reads through one name what it replaces through another one", () => {
    const a = program("class W { v: P = { n: 1 }; take(): i32 { const h = w.v; this.v = { n: 9 }; return h.n; } } const w = new W();", "export function main(): i32 {", "return w.take(); }");
    expect(a.errors).toEqual(["MT7030 3: w.take() | 3: w.take()"]);
    const g = program("const g: { xs: P[] } = { xs: [{ n: 1 }] };", "function f(p: { xs: P[] }): i32 { let s: i32 = 0; for (const x of g.xs) { p.xs = []; s += x.n; } return s; }", "export function main(): i32 {", "return f(g); }");
    expect(g.errors).toEqual([expect.stringMatching(/^MT7030 4: f\(g\)/)]);
  });
});

describe("a function value that returns a part of its argument", () => {
  test("the result is another name of the part", () => {
    const stored = ["const gs: ((b: Box) => P)[] = [(b) => b.v, (b) => ({ n: b.v.n })];", "export function main(): i32 { const b: Box = { v: { n: 1 } }; const r = gs[0]!(b);", "r.n = 5;"];
    expect(program(...stored, "return b.v.n; }").errors).toEqual([expect.stringMatching(/^MT7030 3: r.n = 5/)]);
    expect(program(...stored, "return r.n; }").errors).toEqual([]);
  });

  test("the result of a parameter that is a function", () => {
    const a = program("function use(get: (b: Box) => P, b: Box): void { get(b).n = 5; }", "export function main(): i32 { const b: Box = { v: { n: 1 } };", "use((x) => x.v, b);", "return b.v.n; }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 3: use/)]);
  });
});

describe("comparators", () => {
  const two = "export function main(): i32 { const xs: P[] = [{ n: 2 }, { n: 1 }];";

  test("a comparator writes the elements it gets", () => {
    const a = program(two, "xs.sort((a, b) => { a.n += 0; b.n += 0; return a.n - b.n; }); xs[0]!.n = 1; return xs[0]!.n; }");
    expect(a.errors).toEqual([]);
    expect([a.local("a"), a.local("b")]).toEqual(["alias mut", "alias mut"]);
    // The two elements are not one object.
    expect(program("function by(a: P, b: P): i32 { a.n += b.n; return a.n; }", two, "xs.sort(by); return xs[0]!.n; }").errors).toEqual([]);
  });

  test("a comparator does not use the array", () => {
    expect(program(two, "xs.sort((a, b) => a.n - b.n + xs.length);", "return xs[0]!.n; }").errors).toEqual([expect.stringMatching(/^MT7030 2: xs.length/)]);
  });

  test("neither does a function it calls", () => {
    const made = "const all: P[] = [{ n: 2 }, { n: 1 }]; const other: P[] = [];";
    const sorted = (helper: string): readonly string[] => analyse(`interface P { n: i32 } ${made} ${helper}\nexport function main(): i32 { all.sort((a, b) => { help(); return a.n - b.n; }); return all.length; }`).errors;
    for (const body of ["all.push({ n: 3 });", "all[0]!.n += 1;", "if (all.length > 5) other.pop();", "if (all[0]!.n > 1) other.pop();"]) expect([body, sorted(`function help(): void { ${body} }`)]).toEqual([body, [expect.stringMatching(/^MT7030 2: help\(\)/)]]);
    expect(sorted("function help(): void { other.push({ n: 3 }); }")).toEqual([]);
  });

  test("the elements of a sorted copy are those of the array", () => {
    const sorted = "const ys = xs.toSorted((a, b) => { a.n += 0; return a.n - b.n; });";
    expect(program(two, sorted, "return ys[0]!.n; }").errors).toEqual([]);
    expect(program(two, sorted, "return ys[0]!.n + xs[0]!.n; }").errors).toEqual([expect.stringMatching(/^MT7030 2: a.n \+= 0/)]);
  });
});

describe("the names of the other variables of a place", () => {
  test("an assignment with `??=` ends a name that had no object", () => {
    const a = program("export function main(p?: P): boolean { const h = p; p ??= { n: 1 }; p.n += 1; return h === undefined; }");
    expect(a.errors).toEqual([]);
    expect(a.local("h")).toBe("owned");
  });

  test("the loop over a converted array writes objects of another type", () => {
    const wide = "export function main(): i32 { const xs: { n: i32; m: i32 }[] = [{ n: 1, m: 2 }];";
    expect(program(wide, "for (const x of xs as P[])", "x.n = 9;", "return xs[0]!.n; }").errors).toEqual([expect.stringMatching(/^MT7032 3: x.n = 9/)]);
    expect(program(wide, "let s: i32 = 0; for (const x of xs as P[]) s += x.n;", "return s + xs[0]!.n; }").errors).toEqual([]);
  });
});

describe("diagnostics", () => {
  const spawn = "const all: P[] = []; function spawn(p: P): void { all.push(p); } function moveAll(): void { for (const a of all) a.n++; }";

  test("an object that a call keeps in the module or in a field is reported where it is written", () => {
    const a = program(spawn, "export function main(): i32 { const p: P = { n: 1 };", "spawn(p);", "moveAll();", "return p.n; }");
    expect(a.errors).toEqual(["MT7030 4: moveAll() | 3: spawn(p)"]);
    const scene = program("class Scene { nodes: P[] = []; add(p: P): void { this.nodes.push(p); } step(): void { for (const x of this.nodes) x.n++; } }", "export function main(): i32 { const scene = new Scene(); const p: P = { n: 1 };", "scene.add(p);", "scene.step();", "return p.n; }");
    expect(scene.errors).toEqual(["MT7030 4: scene.step() | 3: scene.add(p)"]);
    expect(scene.messages).toEqual(["`scene.nodes[…]` is written while `p` names the same object"]);
  });

  test("the message names the object and not the number that is written", () => {
    const a = program("export function main(): i32 { const p: P = { n: 1 }; const o: Two = { a: p, b: { n: 2 } };", "p.n = 5;", "return o.a.n; }");
    expect(a.messages).toEqual(["`p` is written while `o.a` names the same object"]);
  });

  test("the message names an argument by its source", () => {
    const a = program("class H { a: P = { n: 1 }; go(p: P): void { p.n = this.a.n + 1; } }", "export function main(): i32 { const h = new H();", "h.go(h.a);", "return h.a.n; }");
    expect(a.messages).toEqual(["the callee writes `h.a` and uses it under another name as well"]);
  });

  test("the result of a function that is one of two objects", () => {
    const larger = "function larger(a: P, b: P): P { return a.n > b.n ? a : b; }";
    const main = "export function main(): i32 { const a: P = { n: 1 }, b: P = { n: 2 };";
    expect(program(larger, main, "larger(a, b).n = 0;", "return b.n; }").errors).toEqual([expect.stringMatching(/^MT7031 3: larger\(a, b\).n = 0/)]);
    expect(program(larger, main, "larger(a, b).n = 0;", "return 0; }").errors).toEqual([]);
    const named = program(larger, main, "const top = larger(a, b);", "top.n = 0;", "return b.n; }");
    expect(named.errors).toEqual([expect.stringMatching(/^MT7030 4: top.n = 0/)]);
  });

  test("the help for a default names `??=`", () => {
    const a = program("export function main(into?: i32[]): i32[] { const out = into ?? [];", "out.push(1);", "return out; }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 2: out.push\(1\)/)]);
    expect(a.helps).toEqual([expect.stringContaining("`into ??= …`")]);
  });
});

describe("a callee that writes an object under two names", () => {
  const main = "export function main(): i32 { const p: P = { n: 0 }; const t: Box = { v: p };";

  test.each([
    ["two parameters", "function f(a: P, b: P): void { a.n = 1; b.n = 2; }", "f(p, t.v);"],
    ["a field that holds an object", "function f(a: { v: P }, b: { v: P }): void { a.v = { n: 1 }; b.v = { n: 2 }; }", "const o = { t }; f(t, o.t); p.n = o.t.v.n;"],
    ["a captured name", "", "const f = (): void => { p.n = 1; t.v.n = 2; }; f();"],
    ["a lambda that calls another one", "", "const g = (): void => { p.n = 1; }; const f = (): void => { g(); t.v.n = 2; }; f();"],
  ])("%s", (_, f, body) => {
    expect(program(f, main, body, "return p.n * 10 + t.v.n; }").errors).toEqual([expect.stringMatching(/^MT7030 3: /)]);
  });

  test("the callee gives the slot of one name another object", () => {
    expect(program("function f(a: P, b: Box): void { a.n = 1; b.v = { n: 2 }; }", main, "f(p, t);", "return p.n * 10 + t.v.n; }").errors).toEqual([]);
  });

  test("the callee overwrites what was old before the call", () => {
    expect(program("function f(b: P): void { b.n = 2; }", main, "p.n = 5; f(t.v);", "return t.v.n; }").errors).toEqual([]);
  });
});

describe("a callee that keeps one object under two names, which it reached through two of its own", () => {
  const C = "class C { k: i32 = 0; xs: P[] = [{ n: 5 }, { n: 6 }, { n: 8 }]; f(y: P[]): Two { this.k = 1; y[1]!.n = 7; return { a: y[0]!, b: this.xs[AT]! }; } }";
  const W = "interface W { s: P; r: P; p: P } function f(x: W, y: W): Two { x.s.n = 1; y.r.n = 2; return { a: x.p, b: y.p }; }";
  const w = "const w: W = { s: { n: 0 }, r: { n: 0 }, p: { n: 5 } };";

  test.each([
    ["a parameter and the receiver", C.replace("AT", "0"), "const c = new C(); const q = c.f(c.xs);"],
    ["two parameters", W, `${w} const q = f(w, w);`],
    ["an object and a part of it", "interface H { k: i32; p: P; s: P } interface I { h: H; j: i32 } function f(x: I, y: H): Two { x.j = 1; y.s.n = 7; return { a: x.h.p, b: y.p }; }", "const i: I = { h: { k: 0, p: { n: 5 }, s: { n: 0 } }, j: 0 }; const q = f(i, i.h);"],
    ["a captured variable and a parameter", W, `${w} const g = (y: W): Two => { w.s.n = 1; y.r.n = 2; return { a: w.p, b: y.p }; }; const q = g(w);`],
  ])("%s", (_, f, body) => {
    expect(program(f, `export function main(): i32 { ${body}`, "q.a.n = 9;", "return q.b.n; }").errors).toEqual([expect.stringMatching(/^MT7030 3: q\.a\.n = 9/)]);
  });

  test("elements it stores in an array", () => {
    const f = "function f(x: { k: i32; xs: P[] }, y: P[], out: P[]): void { x.k = 1; y[1]!.n = 7; out.push(y[0]!); out.push(x.xs[0]!); }";
    const found = program(f, "export function main(): i32 { const w = { k: 0 as i32, xs: [{ n: 5 }, { n: 6 }] as P[] }; const out: P[] = []; f(w, w.xs, out);", "out[0]!.n = 9;", "return out[1]!.n; }");
    expect(found.errors).toEqual([expect.stringMatching(/^MT7030 3: /)]);
  });

  test("two objects stay two", () => {
    expect(program(C.replace("AT", "2"), "export function main(): i32 { const c = new C(); const q = c.f(c.xs); q.a.n = 9; return q.b.n; }").errors).toEqual([]);
    expect(program(W, `export function main(): i32 { ${w} const v: W = { s: { n: 0 }, r: { n: 0 }, p: { n: 5 } }; const q = f(w, v); q.a.n = 9; return q.b.n; }`).errors).toEqual([]);
  });
});

describe("a write through a name whose field holds another object by now", () => {
  const main = "export function main(): i32 { const o: P = { n: 2 }; const t: Two = { a: { n: 1 }, b: { n: 3 } }; const w: Two[] = [t];";

  test.each([
    ["a field of the old object", "", "t.a = o;", "w[0]!.a.n = 9; return o.n; }"],
    ["a callee that gets the old object", "function set(p: P): void { p.n = 9; }", "t.a = o;", "set(w[0]!.a); return o.n; }"],
    ["a callee that gets the object around it", "function set(x: Two): void { x.a.n = 9; }", "t.a = o;", "set(w[0]!); return o.n; }"],
    ["a callee that stores the new one", "function put(x: Two, p: P): void { x.a = p; }", "put(t, o);", "w[0]!.a.n = 9; return o.n; }"],
    ["the round before the store", "", "for (let i: i32 = 0; i < 2; i++) { w[0]!.a.n = 9; t.a = o; }", "return o.n; }"],
  ])("%s", (_, f, store, rest) => {
    expect(program(f, main, store, rest).errors).toEqual([expect.stringMatching(/^MT7030 [34]: /)]);
  });

  test("the slot is replaced, or only other fields are written", () => {
    expect(program("", main, "t.a = o;", "w[0]!.a = { n: 4 }; return o.n; }").errors).toEqual([]);
    expect(program("", main, "t.a = o;", "w[0]!.b.n = 9; return o.n; }").errors).toEqual([]);
  });
});

describe("a value that is asserted and dropped", () => {
  const TAKE = "const g: { l: P[] } = { l: [{ n: 2 }] }; function take(q: { l: P[] }): i32 { const old = q.l; look(); q.l = []; return old.length + q.l.length; }";
  const main = "export function main(): i32 {";

  test("the assertion reads the place, which the caller has under another name", () => {
    const found = (body: string): readonly string[] => program(TAKE, `function look(): void { ${body} }`, main, "return take(g); }").errors;
    expect(found("g.l[0]!;")).toEqual([expect.stringMatching(/^MT7030 4: take\(g\)/)]);
    expect(found("")).toEqual([]);
  });
});

describe("arrays of numbers", () => {
  const TWO = "interface Q { ns: i32[] } function sum(v: Q): i32 { let s: i32 = 0; for (const x of v.ns) s += x; return s; } function size(v: Q): i32 { return v.ns.length; }";
  const main = "export function main(): i32 { const ns: i32[] = [7]; const q: Q = { ns };";

  test("a callee that iterates an array reads its elements", () => {
    expect(program(TWO, main, "ns[0] = 1;", "return sum(q); }").errors).toEqual([expect.stringMatching(/^MT7030 3: ns\[0\] = 1/)]);
    expect(program("interface Q { ns: i32[] } function sum(v: Q): i32 { return v.ns.reduce((a, b) => a + b, 0); }", main, "ns[0] = 1;", "return sum(q); }").errors).toHaveLength(1);
    expect(program(TWO, main, "const s = sum(q); ns[0] = 1;", "return s + ns[0]!; }").errors).toEqual([]);
  });

  test("a write at a position that can be the length changes the length", () => {
    expect(program(TWO, main, "ns[1] = 1;", "return size(q); }").errors).toEqual([expect.stringMatching(/^MT7030 3: ns\[1\] = 1/)]);
    // The element before the last one is there.
    expect(program(TWO, main, "ns[ns.length - 1] = 1;", "return size(q); }").errors).toEqual([]);
    const set = "function set(a: i32[], b: readonly i32[]): i32 { a[1] = 1; return b.length; }";
    expect(program(set, "export function main(): i32 { const ns: i32[] = [7];", "return set(ns, ns); }").errors).toEqual([expect.stringMatching(/^MT7030 3: set\(ns, ns\)/)]);
  });
});
