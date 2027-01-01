// Operations that visit every element: `forEach`, `map`, `filter`, `flatMap`, `reduce` and
// `Array.from`, with callbacks that write their element, the variables around them and the
// array itself. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call, lower } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const ARRAYS = ["[]", "[4]", "[3,1,2,5]"];
const calls = (...fns: readonly string[]): readonly Call[] => fns.flatMap((fn) => ARRAYS.map((xs): Call => [fn, xs]));
const POINTS = "[{x:1,n:[1]},{x:2,n:[]},{x:3,n:[3,3]}]";

/** The text of one function of the printed program. A function with a second form has a suffix in its name. */
function fnText(text: string, name: string): string {
  const found = text.split("\nfn @").find((part) => part.startsWith(`${name}(`) || part.startsWith(`${name}.value(`));
  if (found === undefined) throw new Error(`the program has no function "${name}"`);
  return found.slice(0, found.indexOf("\n}\n"));
}

// ------------------------------------------------------------------------------------
// Values
// ------------------------------------------------------------------------------------

test("results of inline callbacks, named functions and blocks", () => {
  agree(
    `
    function double(x: i32): i32 { return x * 2; }
    function tell(x: i32, i: i32): i32 { return x * 10 + i; }
    export function map(xs: i32[]): i32[] { return xs.map((x) => x + 1); }
    export function mapIndex(xs: i32[]): i32[] { return xs.map((x, i) => x * i); }
    export function mapArray(xs: i32[]): i32[] { return xs.map((x, i, all) => x + all.length); }
    export function mapNamed(xs: i32[]): i32[] { return xs.map(double); }
    export function mapTwo(xs: i32[]): i32[] { return xs.map(tell); }
    export function mapBlock(xs: i32[]): i32[] { return xs.map((x) => { if (x > 2) return 0; return x; }); }
    export function filter(xs: i32[]): i32[] { return xs.filter((x) => x > 2); }
    export function filterIndex(xs: i32[]): i32[] { return xs.filter((x, i) => i !== 1); }
    export function flat(xs: i32[]): i32[] { return xs.flatMap((x) => fill(x, x)); }
    export function sum(xs: i32[]): i32 { return xs.reduce((a, x) => a + x, 100); }
    export function difference(xs: i32[]): i32 { return xs.reduceRight((a, x, i) => a * 2 - x * i, 1); }
    export function size(xs: i32[]): i32 { return xs.reduce((a, x, i, all) => a + all.length, 0); }
    export function none(xs: i32[]): i32 { return xs.map((x) => x).length; }
    `,
    calls("map", "mapIndex", "mapArray", "mapNamed", "mapTwo", "mapBlock", "filter", "filterIndex", "flat", "sum", "difference", "size", "none"),
  );
});

test("Array.from with a length", () => {
  agree(
    `
    interface Point { x: i32 }
    export function squares(n: i32): i32[] { return Array.from({ length: n }, (_, i) => i * i); }
    export function points(n: i32): Point[] { return Array.from({ length: n }, (_, i) => ({ x: i })); }
    `,
    ["squares", "points"].flatMap((fn) => ["0", "3", "-1"].map((n): Call => [fn, n])),
  );
});

test("strings and objects as elements and as accumulators", () => {
  agree(
    `
    interface Point { x: i32; n: i32[] }
    interface Sum { total: i32; xs: i32[] }
    export function texts(ts: string[]): string[] { return ts.filter((t) => t.length > 1).map((t) => t.toUpperCase()); }
    export function xs(ps: Point[]): i32[] { return ps.map((p) => p.x); }
    export function kept(ps: Point[]): Point[] { return ps.filter((p) => p.n.length > 0); }
    export function inner(ps: Point[]): i32[] { return ps.flatMap((p) => p.n); }
    export function total(ps: Point[]): Sum { return ps.reduce((s, p) => { s.total += p.x; s.xs.push(p.x); return s; }, { total: 0, xs: fill(0, 0) }); }
    export function again(ps: Point[]): Sum { return ps.reduce((s, p) => ({ total: s.total + p.x, xs: s.xs }), { total: 0, xs: fill(1, 7) }); }
    export function joined(ts: string[]): string { return ts.reduce((a, t) => a.concat(t), ""); }
    `.replace("a.concat(t)", "a.padEnd(a.length + 1, t)"),
    [["texts", '["a","bc","def"]'], ...["xs", "kept", "inner", "total", "again"].flatMap((fn): readonly Call[] => [[fn, POINTS], [fn, "[]"]]), ["joined", '["a","b"]']],
  );
});

test("elements that can be absent", () => {
  agree(
    `
    export function same(xs: (i32 | undefined)[]): (i32 | undefined)[] { return xs.map((x) => x); }
    export function at(xs: i32[]): (i32 | undefined)[] { return xs.map((x) => xs.at(x)); }
    `,
    [["same", "[1,undefined,2]"], ...calls("at")],
  );
});

// ------------------------------------------------------------------------------------
// Callbacks with effects
// ------------------------------------------------------------------------------------

test("callbacks assign variables of the function around them", () => {
  const { text } = agree(
    `
    interface R { n: i32; last: i32; xs: i32[] }
    export function count(xs: i32[]): R { let n: i32 = 0; let last: i32 = -1; const out = fill(0, 0); xs.forEach((x, i) => { n += x; last = i; out.push(n); }); return { n, last, xs: out }; }
    export function early(xs: i32[]): i32 { let n: i32 = 0; xs.forEach((x) => { if (x === 1) return; n += x; }); return n; }
    export function parameter(xs: i32[]): R { let n: i32 = 0; xs.forEach((x, i) => { x += 1; i += 10; n += x * i; }); return { n, last: 0, xs }; }
    `,
    calls("count", "early", "parameter"),
  );
  // A write to another array leaves the loop statement.
  expectMir(fnText(text, "count"), `// CHECK: for {{.*}} in each read _0`);
  expect(fnText(text, "count")).not.toContain("seq.length");
});

test("a write through the element reaches the array", () => {
  const { text } = agree(
    `
    interface Point { x: i32; n: i32[] }
    function grow(p: Point): void { p.x += 10; p.n.push(p.x); }
    export function field(ps: Point[]): Point[] { ps.forEach((p, i) => { p.x = i; }); return ps; }
    export function deep(ps: Point[]): Point[] { ps.forEach((p) => { p.n.push(p.x); }); return ps; }
    export function named(ps: Point[]): Point[] { ps.forEach(grow); return ps; }
    export function through(ps: Point[]): Point[] { ps.forEach((p) => grow(p)); return ps; }
    export function inner(rows: Point[][]): Point[][] { rows.forEach((row) => row.forEach((p) => { p.x = row.length; })); return rows; }
    `,
    [...["field", "deep", "named", "through"].flatMap((fn): readonly Call[] => [[fn, POINTS], [fn, "[]"]]), ["inner", `[${POINTS},[],${POINTS}]`]],
  );
  expectMir(fnText(text, "field"), `// CHECK: for {{.*}}mut{{.*}} in each read _0`);
  // The inner callback reads the row it runs over, so the element is not the only way to it.
  expectMir(fnText(text, "inner"), `// CHECK: seq.length`);
});

test("callbacks that change the array they run over", () => {
  const { text } = agree(
    `
    interface R { xs: i32[]; n: i32 }
    export function grow(xs: i32[]): i32[] { xs.forEach((x) => { xs.push(x); }); return xs; }
    export function shrink(xs: i32[]): R { let n: i32 = 0; xs.forEach((x) => { xs.pop(); n += x; }); return { xs, n }; }
    export function shift(xs: i32[]): R { let n: i32 = 0; xs.forEach((x) => { xs.shift(); n += x; }); return { xs, n }; }
    export function kept(xs: i32[]): i32[] { return xs.filter((x) => { xs.pop(); return true; }); }
    export function sum(xs: i32[]): i32 { return xs.reduce((a, x) => { xs.pop(); return a + x; }, 0); }
    export function back(xs: i32[]): i32 { return xs.reduceRight((a, x) => { xs.shift(); return a + x; }, 0); }
    export function mapped(xs: i32[]): i32[] { return xs.map((x) => { xs.push(0); return x; }); }
    export function third(xs: i32[]): i32[] { xs.forEach((x, i, all) => { all.push(x); }); return xs; }
    export function called(xs: i32[]): i32[] { const add = (x: i32): void => { xs.push(x); }; xs.forEach((x) => add(x)); return xs; }
    `,
    calls("grow", "shrink", "shift", "kept", "sum", "back", "mapped", "third", "called"),
  );
  // The bound is the length at the start, and each visit tests that its element is there.
  expectMir(
    fnText(text, "grow"),
    `
    // CHECK: let [[N:_[0-9]+]]: i32 = rt seq.length(read _0)
    // CHECK-NEXT: for 'l0 [[I:_[0-9]+]]{{.*}} in range(0i32, read [[N]])
    // CHECK: [[M:_[0-9]+]]: i32 = rt seq.length(read _0)
    // CHECK-NEXT: lt read [[I]], read [[M]]
    // CHECK-NEXT: if read
    `,
  );
  for (const name of ["shrink", "shift", "kept", "sum", "mapped", "third", "called"]) expect(fnText(text, name)).toContain("seq.length(read _0)");
});

test("an array and a module-level array", () => {
  const { text } = agree(
    `
    const all = fill(3, 1);
    function log(x: i32): void { all.push(x); }
    export function own(): i32 { let n: i32 = 0; all.forEach((x) => { log(x); n += x; }); return n + all.length; }
    export function other(xs: i32[]): i32 { xs.forEach((x) => log(x)); return all.length; }
    `,
    [["own"], ["other", "[1,2]"]],
  );
  expect(fnText(text, "own")).toContain("seq.length");
  expect(fnText(text, "other").split("seq.length")).toHaveLength(2);
});

test("map over an array that loses elements", () => {
  // JavaScript leaves holes, which read as undefined; with elements that cannot be absent the result is shorter.
  const source = (ty: string) => `export function f(xs: i32[]): (${ty})[] { return xs.map((x): ${ty} => { xs.pop(); return x; }); }`;
  agree(source("i32 | undefined"), calls("f"));
  expect(lower(source("i32")).call("f", "[1,2,3,4]")).toBe("[1,2]");
});

test("the loop over a part of an object", () => {
  const { text } = agree(
    `
    interface Board { rows: i32[][]; names: i32[]; n: i32 }
    export function fields(b: Board): Board { b.rows.forEach((row) => { b.n += row.length; b.names.push(b.n); }); return b; }
    export function rows(b: Board): Board { b.rows.forEach((row) => { row.forEach((x) => { b.names.push(x); }); }); return b; }
    `,
    ["fields", "rows"].map((fn): Call => [fn, "{rows:[[1,2],[],[3]],names:[],n:0}"]),
  );
  // Another property of the object is other storage.
  expect(fnText(text, "fields").split("seq.length")).toHaveLength(2);
  expect(fnText(text, "rows")).not.toContain("seq.length");
});

test("a variable that gets another array while a loop runs", () => {
  // The loop goes on over the array it began with.
  agree(
    `
    interface R { xs: i32[]; n: i32 }
    export function assigned(xs: i32[]): R { let n: i32 = 0; xs.forEach((x) => { xs = fill(1, x); n += x; }); return { xs, n }; }
    export function grown(ys: i32[]): R { let xs = ys; let n: i32 = 0; xs.forEach((x, i, all) => { xs = fill(2, 0); n += all.length + x; }); return { xs, n }; }
    `,
    calls("assigned", "grown"),
  );
});

test("an array selected by a run-time key", () => {
  agree(
    `
    type Side = "left" | "right";
    interface Table { left: i32[]; right: i32[] }
    interface R { t: Table; n: i32 }
    export function sum(t: Table, s: Side): i32 { let n: i32 = 0; t[s].forEach((x) => { n += x; }); return n; }
    export function pushed(t: Table, s: Side): R { const n = t[s].push(7); return { t, n }; }
    export function grow(t: Table, s: Side): R { let n: i32 = 0; t[s].forEach((x) => { t[s].push(x); t.left.pop(); n += x; }); return { t, n }; }
    export function found(t: Table, s: Side): i32 | undefined { return t[s].find((x) => x > 1); }
    export function sorted(t: Table, s: Side): Table { t[s].sort((a, b) => b - a); return t; }
    `,
    ["sum", "pushed", "grow", "found", "sorted"].flatMap((fn) => ['"left"', '"right"'].map((side): Call => [fn, "{left:[1,2,3],right:[5,6]}", side])),
  );
});

test("a callback that is a value", () => {
  agree(
    `
    type Visit = (x: i32) => i32;
    interface R { xs: i32[]; n: i32 }
    export function chosen(xs: i32[], up: boolean): i32[] { const f: Visit = up ? (x) => x + 1 : (x) => x - 1; return xs.map(f); }
    export function counting(xs: i32[], up: boolean): i32[] { let n: i32 = 0; const f: Visit = up ? (x) => { n += x; return n; } : (x) => x; const g = f; xs.map(g); return xs.map(f); }
    function apply(xs: i32[], f: Visit): i32[] { return xs.map(f); }
    export function passed(xs: i32[], up: boolean): i32[] { let n: i32 = 0; const ys = apply(xs, (x) => { n += x; return n; }); return up ? ys : apply(xs, (x) => x * n); }
    export function order(xs: i32[], up: boolean): i32[] { const f = up ? (a: i32, b: i32): i32 => a - b : (a: i32, b: i32): i32 => b - a; xs.sort(f); return xs; }
    `,
    ["chosen", "counting", "passed", "order"].flatMap((fn) => ARRAYS.flatMap((xs) => ["true", "false"].map((up): Call => [fn, xs, up]))),
  );
});

test("an element that the callback replaces through the array", () => {
  agree(
    `
    interface Point { x: i32 }
    export function numbers(xs: i32[]): i32[] { xs.forEach((x, i) => { xs[i] = x * 2; if (i > 0) xs[i - 1] = x; }); return xs; }
    export function objects(ps: Point[]): Point[] { ps.forEach((p, i) => { ps[i] = { x: p.x + 1 }; }); return ps; }
    export function swapped(ps: Point[]): Point[] { ps.forEach((p, i) => { p.x += i; const last = ps.pop(); if (last !== undefined) ps.unshift(last); }); return ps; }
    `,
    [...calls("numbers"), ["objects", "[{x:1},{x:2}]"], ["swapped", "[{x:1},{x:2},{x:3}]"]],
  );
});

test("the element an operation gives is the one the callback got", () => {
  agree(
    `
    interface Point { x: i32 }
    export function kept(ps: Point[]): Point[] { return ps.filter((p) => { ps.pop(); return p.x > 0; }); }
    export function old(ps: Point[]): Point[] { return ps.filter((p, i) => { ps[i] = { x: 0 }; return p.x > 1; }); }
    export function first(ps: Point[]): Point | undefined { return ps.find((p) => { ps.reverse(); return p.x > 1; }); }
    export function grown(ps: Point[]): Point[] { return ps.filter((p) => { ps.push({ x: 7 }); p.x += 1; return true; }); }
    `,
    ["kept", "old", "first", "grown"].map((fn): Call => [fn, "[{x:1},{x:2},{x:3}]"]),
  );
  // A write belongs to the object in the array, which is not at its position any more.
  expect(() => lower(`interface P { x: i32 } export function f(ps: P[]): P[] { return ps.filter((p) => { p.x += 1; ps.pop(); return true; }); }`)).toThrow("MT7030");
});

test("the array can be a property of every member of a union, and an argument that was left out", () => {
  agree(
    `
    type Node = { kind: "a"; items: i32[] } | { kind: "b"; items: i32[]; n: i32 };
    export function size(node: Node): i32 { return node.items.length; }
    export function sum(node: Node): i32 { return node.items.reduce((a, x) => a + x, 0); }
    function collect(value: i32, into: i32[] = []): i32[] { into.push(value); return into; }
    export function given(xs: i32[]): i32 { return collect(1, xs).length + xs.length; }
    export function omitted(): i32 { return collect(1).length; }
    `,
    [...["size", "sum"].flatMap((fn): readonly Call[] => [[fn, '{kind:"a",items:[1,2]}'], [fn, '{kind:"b",items:[3],n:1}']]), ["given", "[1,2]"], ["omitted"]],
  );
});
