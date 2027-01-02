// Assignment targets and the places below them: elements, keys, members of a union,
// optional chains. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("a write to an element replaces it, and at the length it appends", () => {
  const { text, call } = agree(
    `
    interface P { x: i32 }
    export function set(xs: i32[], i: i32, v: i32): i32[] { xs[i] = v; return xs; }
    export function object(ps: P[], i: i32): P[] { const p: P = { x: 7 }; ps[i] = p; return ps; }
    export function add(xs: i32[], i: i32): i32[] { xs[i]! += 5; return xs; }
    export function squares(n: i32): i32[] { const out: i32[] = []; for (let i: i32 = 0; i < n; i++) out[i] = i * i; return out; }
    export function result(xs: i32[], i: i32): i32 { return (xs[i] = 4) + xs.length; }
    export function grid(rows: i32[][], y: i32, x: i32): i32[][] { rows[y]![x] = 9; return rows; }
    `,
    [
      ...["0", "1", "2"].map((i): Call => ["set", "[1,2]", i, "9"]),
      ["set", "[]", "0", "9"],
      ["object", "[{x:1}]", "0"],
      ["object", "[{x:1}]", "1"],
      ["add", "[1,2]", "1"],
      ["squares", "4"],
      ["result", "[1]", "1"],
      ["grid", "[[1],[2]]", "1", "0"],
      ["grid", "[[1],[2]]", "1", "1"],
      ["grid", "[[1],[2]]", "2", "0"],
    ],
  );
  // JavaScript gives the array a hole, or a property that is no element.
  expect(() => call("set", "[1,2]", "3", "9")).toThrow();
  expect(() => call("set", "[1,2]", "-1", "9")).toThrow();
  expect(() => call("add", "[1,2]", "2")).toThrow();
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @set.value(
    // CHECK: seq.push(read _0, read _2)
    `,
  );
});

test("indices of other integer types, and a constant index", () => {
  agree(
    `
    export function wide(xs: i32[], i: i64): i32 | undefined { return xs[i]; }
    export function small(xs: i32[], i: u8): i32 | undefined { return xs[i]; }
    export function size(xs: i32[], i: usize): i32 { return xs[i]!; }
    export function first(xs: i32[]): i32 | undefined { return xs[0]; }
    export function assert(xs: i32[]): i32 { return xs[1]! + 1; }
    `,
    [
      ...["0", "2", "-1"].map((i): Call => ["wide", "[4,5]", i]),
      ...["1", "2"].map((i): Call => ["small", "[4,5]", i]),
      ["size", "[4,5]", "1"],
      ["first", "[]"],
      ["first", "[3]"],
      ["assert", "[1,2]"],
    ],
  );
});

test("a property that a key selects at run time", () => {
  const { text } = agree(
    `
    type Side = "left" | "right";
    interface P { x: i32 }
    export function read(r: Record<Side, i32>, k: Side): i32 { return r[k]; }
    export function write(r: Record<Side, i32>, k: Side): Record<Side, i32> { r[k] = 9; r[k] += 1; return r; }
    export function object(r: Record<Side, P>, k: Side): Record<Side, P> { const p = r[k]; k = "left"; p.x = 5; return r; }
    export function list(r: Record<Side, i32[]>, k: Side): Record<Side, i32[]> { r[k].push(1); r[k][0] = r[k].length; return r; }
    export function once(r: Record<Side, i32>): i32[] { let n: i32 = 0; const key = (): Side => { n += 1; return "right"; }; r[key()] += 2; return [n, r.left, r.right]; }
    `,
    [
      ...['"left"', '"right"'].flatMap((k): Call[] => [
        ["read", "{left:1,right:2}", k],
        ["write", "{left:1,right:2}", k],
        ["object", "{left:{x:1},right:{x:2}}", k],
        ["list", "{left:[],right:[7]}", k],
      ]),
      ["once", "{left:1,right:2}"],
    ],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @read(
    // CHECK: match {{_[0-9]+}} exhaustive {
    // CHECK: = read _0.left
    // CHECK: = read _0.right
    `,
  );
});

test("the members of a union", () => {
  const { text } = agree(
    `
    interface P { x: i32 }
    type Shape = { kind: "circle"; at: P; r: i32 } | { kind: "path"; points: P[] } | { kind: "empty"; r: i32 };
    export function write(s: Shape): Shape { if (s.kind === "circle") { s.at.x = 9; s.r += 1; } else if (s.kind === "path") s.points.push({ x: 1 }); return s; }
    export function name(s: Shape): Shape { if (s.kind !== "circle") return s; const at = s.at; at.x *= 2; return s; }
    export function common(s: Shape): i32 { return s.kind === "path" ? -1 : s.r; }
    export function kind(s: Shape): string { return s.kind; }
    export function replace(s: Shape): Shape { let t = s; if (t.kind === "empty") t = { kind: "path", points: [] }; return t; }
    `,
    ["write", "name", "common", "kind", "replace"].flatMap((fn) => ['{kind:"circle",at:{x:3},r:1}', '{kind:"path",points:[]}', '{kind:"empty",r:5}'].map((s): Call => [fn, s])),
  );
  expectMir(
    text,
    `
    // A projection selects the member; nothing binds or copies the payload.
    // CHECK-LABEL: fn @write.value(
    // CHECK: match _0
    // CHECK: .at.x = 9i32
    `,
  );
});

test("optional chains as values and as places", () => {
  agree(
    `
    interface P { x: i32; next?: P; tags: string[]; name(): string }
    interface Q { x: i32; tags: string[]; inner?: { list: i32[] } }
    export function value(q: Q | undefined): i32 | undefined { return q?.x; }
    export function deep(q: Q | undefined): i32 | undefined { return q?.inner?.list[1]; }
    export function length(q: Q | undefined): i32 { return q?.inner?.list.length ?? -1; }
    export function append(o: { q?: Q }): { q?: Q } { o.q?.inner?.list.push(7); return o; }
    export function element(qs: Q[], i: i32): i32[] { let n: i32 = 0; const r = qs[i]?.tags[(n += 1, 0)]; return [n, r === undefined ? 0 : r.length]; }
    export function named(qs: Q[], i: i32): Q[] { const list = qs[i]?.inner?.list; if (list !== undefined) list.push(3); return qs; }
    export function compare(q: Q | undefined): boolean { return q?.x === 1; }
    `,
    [
      ...["value", "deep", "length", "compare"].flatMap((fn) => ["undefined", "{x:1,tags:[]}", "{x:2,tags:[],inner:{list:[4,5]}}"].map((q): Call => [fn, q])),
      ...["{}", "{q:{x:1,tags:[]}}", "{q:{x:2,tags:[],inner:{list:[4,5]}}}"].map((o): Call => ["append", o]),
      ...["element", "named"].flatMap((fn) => ["0", "1", "2"].map((i): Call => [fn, '[{x:1,tags:["ab"]},{x:2,tags:[],inner:{list:[]}}]', i])),
    ],
  );
});

test("an assertion that fails is a trap with the reason of its form", () => {
  const { text, call } = agree(
    `
    export function element(xs: i32[], i: i32): i32 { return xs[i]!; }
    export function value(x: string | undefined): string { return x!; }
    export function used(x: i32 | undefined): i32 { return x! + 1; }
    `,
    [
      ["element", "[1,2]", "1"],
      ["value", '"a"'],
      ["used", "1"],
    ],
  );
  // JavaScript goes on with \`undefined\`.
  expect(() => call("element", "[1,2]", "2")).toThrow();
  expect(() => call("value", "undefined")).toThrow();
  expectMir(text, `// CHECK-LABEL: fn @value(\n// CHECK: trap assert-present`);
});

test("a property that members of a union declare at one type", () => {
  const { text } = agree(
    `
    type N = { kind: "a"; items: i32[]; at: { x: i32 }; n: i32 } | { kind: "b"; n: i32; s: string; items: i32[]; at: { x: i32 } };
    function add(xs: i32[], v: i32): void { xs.push(v); }
    function where(m: N): { x: i32 } { return m.at; }
    export function write(n: N): N { n.n += 3; n.at.x = n.n; return n; }
    export function pass(n: N): N { n.items.push(4); add(n.items, 5); return n; }
    export function name(n: N): N { const at = n.at; at.x += 2; at.x *= 2; return n; }
    export function loop(n: N): i32 { let sum: i32 = 0; for (const item of n.items) sum += item; return sum; }
    export function place(n: N): N { where(n).x = 9; return n; }
    export function inside(ns: N[], i: i32): N[] { const n = ns[i]; if (n !== undefined) n.items[0] = 6; return ns; }
    `,
    ["write", "pass", "name", "loop", "place"].flatMap((fn): Call[] => [
      [fn, '{kind:"a",items:[1,2],at:{x:1},n:5}'],
      [fn, '{kind:"b",n:6,s:"t",items:[3],at:{x:2}}'],
    ]).concat([["inside", '[{kind:"a",items:[1],at:{x:1},n:5},{kind:"b",n:6,s:"t",items:[3],at:{x:2}}]', "1"]]),
  );
  // The use is written once per member.
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @write
    // CHECK: match _0
    // CHECK: a => {
    // CHECK: b => {
    `,
  );
});
