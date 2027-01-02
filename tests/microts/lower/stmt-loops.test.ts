// Loops. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("while, do and for, with break and continue", () => {
  const { text } = agree(
    `
    export function collatz(n: i32): i32 { let steps: i32 = 0; while (n !== 1) { n = n % 2 === 0 ? n >> 1 : n * 3 + 1; steps++; } return steps; }
    export function skip(n: i32): i32[] { const out: i32[] = []; for (let i: i32 = 0; i < n; i++) { if (i % 3 === 0) continue; if (i > 7) break; out.push(i); } return out; }
    export function once(n: i32): i32 { let c: i32 = 0; do { c++; if (c === 2) continue; if (c > 5) break; } while (c < n); return c; }
    export function two(n: i32): i32[] { const out: i32[] = []; for (let i: i32 = 0, j = n; i < j; i++, j--) out.push(i * 10 + j); return out; }
    export function forever(n: i32): i32 { for (;;) { if (n > 50) return n; n *= 2; } }
    export function empty(n: i32): i32 { let i: i32 = 0; for (; i < n; i += 3); return i; }
    export function outer(n: i32): i32[] {
      const out: i32[] = [];
      rows: for (let y: i32 = 0; y < n; y++) {
        for (let x: i32 = 0; x < n; x++) {
          if (x === 2) continue rows;
          if (y === 2) break rows;
          out.push(y * 10 + x);
        }
        out.push(-1);
      }
      return out;
    }
    export function block(n: i32): i32 { let r: i32 = 0; part: { r = 1; if (n > 1) break part; r = 2; } return r; }
    `,
    [
      ["collatz", "6"],
      ...["skip", "once", "two", "empty", "outer"].flatMap((fn) => ["0", "1", "2", "5", "12"].map((n): Call => [fn, n])),
      ["forever", "3"],
      ["block", "1"],
      ["block", "2"],
    ],
  );
  expectMir(
    text,
    `
    // The step runs after a round that \`continue\` leaves: the jump ends the block around the body.
    // CHECK-LABEL: fn @skip(
    // CHECK: [[I:_[0-9]+]]:i: i32 = 0i32
    // CHECK: loop [[LOOP:'l[0-9]+]] {
    // CHECK: block [[ROUND:'l[0-9]+]] {
    // CHECK: break [[ROUND]]
    // CHECK: break [[LOOP]]
    // CHECK: add read [[I]], 1i32
    `,
  );
});

test("for…of over an array the body leaves as it is", () => {
  const { text } = agree(
    `
    interface P { x: i32; tags: string[] }
    export function sum(xs: i32[]): i32 { let s: i32 = 0; for (const x of xs) s += x; return s; }
    export function write(ps: P[]): P[] { for (const p of ps) { p.x += 1; p.tags.push("t"); } return ps; }
    export function read(ps: P[]): string { let s = ""; for (const p of ps) s += \`\${p.x}\${p.tags.length};\`; return s; }
    export function names(ss: string[]): string { let all = ""; for (const s of ss) { if (s === "") continue; all += s; } return all; }
    export function assigned(xs: i32[]): i32[] { const out: i32[] = []; for (let x of xs) { x *= 2; out.push(x); } return out; }
    export function pairs(es: [string, i32][]): string { let s = ""; for (const [k, v] of es) s += k + v; return s; }
    export function sameType(): i32 { const t: [i32, i32, i32] = [1, 2, 3]; let s: i32 = 0; for (const x of t) s = s * 10 + x; return s; }
    export function literal(): i32 { let s: i32 = 0; for (const x of [4, 5]) s = s * 10 + x; return s; }
    export function nested(rows: i32[][]): i32 { let s: i32 = 0; for (const row of rows) for (const x of row) { if (x < 0) break; s += x; } return s; }
    export function early(xs: i32[], k: i32): i32 { let i: i32 = 0; for (const x of xs) { if (x === k) return i; i++; } return -1; }
    `,
    [
      ["sum", "[]"],
      ["sum", "[1,2,3]"],
      ["write", '[{x:1,tags:[]},{x:2,tags:["a"]}]'],
      ["read", '[{x:1,tags:[]},{x:2,tags:["a"]}]'],
      ["names", '["a","","b"]'],
      ["assigned", "[1,2]"],
      ["pairs", '[["a",1],["b",2]]'],
      ["sameType"],
      ["literal"],
      ["nested", "[[1,-1,5],[],[2,3]]"],
      ["early", "[5,6]", "6"],
      ["early", "[5,6]", "7"],
    ],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @sum(
    // CHECK: _2:x: i32 in each read _0 {
    // CHECK-LABEL: fn @write.value(
    // CHECK: _1:p: &mut P in each read _0 {
    // CHECK-LABEL: fn @read(
    // CHECK: :p: &P in each read _0 {
    `,
  );
});

test("for…of over an array the body changes reads the length before every round", () => {
  const { text } = agree(
    `
    interface P { x: i32 }
    export function grow(xs: i32[]): i32[] { for (const x of xs) if (x > 0) xs.push(x - 1); return xs; }
    export function shrink(xs: i32[]): i32 { let n: i32 = 0; for (const x of xs) { n += x; xs.pop(); } return n; }
    export function other(xs: i32[]): i32[] { const out: i32[] = []; for (const x of xs) { xs[1] = 9; out.push(x); } return out; }
    export function through(ps: P[]): i32[] { const out: i32[] = []; for (const p of ps) { ps[ps.length - 1]!.x = 7; out.push(p.x); } return out; }
    export function called(xs: i32[]): i32[] { const more = (): void => { if (xs.length < 5) xs.push(0); }; let n: i32 = 0; for (const x of xs) { more(); n += x; } xs.push(n); return xs; }
    export function replaced(): i32[] { let xs: i32[] = [1, 2, 3]; const out: i32[] = []; for (const x of xs) { out.push(x); xs = [9]; } return [...out, ...xs]; }
    export function last(): P[] { let all: P[] = [{ x: 1 }, { x: 2 }, { x: 3 }]; for (const p of all) { p.x += 1; if (p.x > 2) { all = []; break; } } return all; }
    `,
    [["grow", "[2,0,1]"], ["shrink", "[1,2,3,4]"], ["other", "[1,2,3]"], ["through", "[{x:1},{x:2}]"], ["called", "[1,2]"], ["replaced"], ["last"]],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @grow.value(
    // CHECK: loop
    // CHECK: seq.length(read _0)
    `,
  );
});

test("a write through the place a call returns is a write of the array it is in", () => {
  const { text } = agree(
    `
    interface P { x: i32 } interface Row { a: { ps: P[] }; b: P[] }
    class C { ps: P[] = [{ x: 1 }, { x: 2 }, { x: 3 }]; qs: P[] = [{ x: 4 }]; at(i: i32): P { return this.ps[i]!; } other(): P { return this.qs[0]!; } }
    const kept: { ps: P[] } = { ps: [{ x: 1 }, { x: 2 }] };
    function last(c: C): P { return c.ps[2]!; }
    function second(): P { return kept.ps[1]!; }
    export function method(): i32[] { const c = new C(); const out: i32[] = []; for (const p of c.ps) { c.at(2).x += 5; out.push(p.x); } return out; }
    export function unused(): i32 { const c = new C(); for (const _ of c.ps) last(c).x += 5; return c.ps[2]!.x; }
    export function global(): i32[] { const out: i32[] = []; for (const p of kept.ps) { second().x += 5; out.push(p.x); } return out; }
    export function element(): i32[] { const rows: Row[] = [{ a: { ps: [{ x: 1 }, { x: 2 }] }, b: [] }]; const out: i32[] = []; for (const p of rows[0]!.a.ps) { rows.at(0)!.a.ps[1]!.x = 9; out.push(p.x); } return out; }
    export function apart(): i32[] { const c = new C(); const out: i32[] = []; for (const p of c.ps) { c.other().x += p.x; out.push(c.qs[0]!.x); } return out; }
    `,
    [["method"], ["unused"], ["global"], ["element"], ["apart"]],
  );
  expectMir(text, `// CHECK-LABEL: fn @apart(\n// CHECK: for`);
});

test("a write in a function the body reaches through others is a write of the array", () => {
  const { text } = agree(
    `
    let list: i32[] = [1, 2, 3]; let others: i32[] = []; let calls: i32 = 0;
    function grow(): void { if (list.length < 5) list.push(0); }
    function even(n: i32): void { calls++; if (n > 0) odd(n - 1); else grow(); }
    function odd(n: i32): void { if (n > 0) even(n - 1); }
    function each(n: i32, f: (n: i32) => void): void { if (n > 0) { f(n); each(n - 1, f); } }
    function note(n: i32): void { others.push(n); [n].forEach((k) => { calls += k; }); }
    export function twice(): i32[] { list = [1, 2, 3]; let n: i32 = 0; for (const x of list) { n += x; even(2); } for (const x of list) { n += x; odd(1); } return [n, list.length]; }
    export function lambda(): i32[] { list = [1, 2]; const out: i32[] = []; for (const x of list) { out.push(x); each(2, () => grow()); } return out; }
    export function local(): i32[] { const xs: i32[] = [1, 2]; const out: i32[] = []; for (const x of xs) { out.push(x); each(x, (n) => { if (xs.length < 4) xs.push(n); }); } return out; }
    export function untouched(): i32[] { list = [1, 2, 3]; others = []; for (const x of list) note(x); return [...others, calls]; }
    `,
    [["twice"], ["lambda"], ["local"], ["untouched"]],
  );
  // The functions are gone through once: an answer for one array is none for another one.
  expectMir(text, `// CHECK-LABEL: fn @untouched(\n// CHECK: for`);
});

test("for…of over a string goes by code points", () => {
  agree(
    `
    export function points(s: string): string[] { const out: string[] = []; for (const c of s) out.push(c); return out; }
    export function count(s: string): i32 { let n: i32 = 0; for (const c of s) { if (c === " ") continue; n++; } return n; }
    `,
    ['""', '"ab c"', '"a\u{1f600}\u00e9"'].flatMap((s): Call[] => [["points", s], ["count", s]]),
  );
});

test("a closure made in a round keeps the variable of that round", () => {
  agree(
    `
    export function header(): i32[] { const fs: (() => i32)[] = []; for (let i: i32 = 0; i < 3; i++) fs.push(() => i * 10); return fs.map((f) => f()); }
    export function inside(): i32[] { const fs: (() => i32)[] = []; for (let i: i32 = 0; i < 3; i++) { const k = i + 1; fs.push(() => k + i); } return fs.map((f) => f()); }
    export function item(xs: i32[]): i32[] { const fs: (() => i32)[] = []; for (const x of xs) fs.push(() => x); return fs.map((f) => f()); }
    export function whileLoop(): i32[] { const fs: (() => i32)[] = []; let n: i32 = 0; while (n < 3) { const now = n; fs.push(() => now); n++; } return fs.map((f) => f()); }
    `,
    [["header"], ["inside"], ["item", "[4,5]"], ["whileLoop"]],
  );
});

test("a loop that returns the element as a place gives its index", () => {
  const { text } = agree(
    `
    interface P { x: i32 }
    function find(ps: P[], k: i32): P | undefined { for (const p of ps) if (p.x === k) return p; return undefined; }
    export function mark(ps: P[], k: i32): P[] { const p = find(ps, k); if (p !== undefined) p.x = -1; return ps; }
    export function direct(ps: P[], k: i32): P[] { const p = find(ps, k); if (p) p.x *= 2; find(ps, k); return ps; }
    `,
    ["mark", "direct"].flatMap((fn) => ["2", "5"].map((k): Call => [fn, "[{x:1},{x:2}]", k])),
  );
  expectMir(text, `// CHECK-LABEL: fn @find(\n// CHECK: -> i32?\n// CHECK: some`);
  expect(text).toContain("pIndex");
});

test("parts of a loop that no round reaches", () => {
  const { text } = agree(
    `
    function id(n: i32): i32 { return n; }
    export function step(n: i32): i32 { for (let i = n; ; id(i++)) { return i; } }
    export function condition(n: i32): i32 { do { return n; } while (id(n++) > 0); }
    export function none(n: i32): i32 { for (; false; id(n++)) n++; while (false) id(n++); return n; }
    export function pass(n: i32): i32 { do { n++; if (n > 3) continue; n += 10; } while (false); return n; }
    `,
    ["step", "condition", "none", "pass"].flatMap((fn) => ["0", "3"].map((n): Call => [fn, n])),
  );
  expect(text.slice(text.indexOf("fn @none(")).split("\n}")[0]).not.toMatch(/\bloop\b/);
});
