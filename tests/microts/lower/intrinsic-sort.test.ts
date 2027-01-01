// Sorting in place and into a new array. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call, lower } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const INTS = ["[]", "[3]", "[10,9,1,-1,100,2]"];

test("a comparator", () => {
  const { text } = agree(
    `
    interface Two { a: i32[]; b: i32[] }
    function order(a: i32, b: i32): i32 { return a - b; }
    export function up(xs: i32[]): i32[] { xs.sort((a, b) => a - b); return xs; }
    export function down(xs: i32[]): i32[] { return xs.toSorted((a, b) => b - a); }
    export function named(xs: i32[]): i32[] { return xs.toSorted(order); }
    export function block(xs: i32[]): i32[] { return xs.toSorted((a, b) => { if (a === 1) return -1; if (b === 1) return 1; return a - b; }); }
    export function both(xs: i32[]): Two { const b = xs.toSorted((x, y) => x - y); return { a: xs, b }; }
    export function counted(xs: i32[], k: i32): i32[] { let n = k; xs.sort((a, b) => { n += 0; return (a - b) * n; }); return xs; }
    `,
    [...["up", "down", "named", "block", "both"].flatMap((fn) => INTS.map((xs): Call => [fn, xs])), ["counted", "[3,1,2]", "1"], ["counted", "[3,1,2]", "-1"]],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @up
    // CHECK-NEXT: sortBy _0
    // CHECK-LABEL: fn @down
    // CHECK-NEXT: let mut [[OUT:_[0-9]+]]: [i32] = read _0
    // CHECK-NEXT: sortBy [[OUT]]
    `,
  );
});

test("the order without a comparator is that of the texts", () => {
  agree(
    `
    export function ints(xs: i32[]): i32[] { return xs.toSorted(); }
    export function floats(xs: f64[]): f64[] { xs.sort(); return xs; }
    export function singles(xs: f32[]): f32[] { xs.sort(); return xs; }
    export function texts(xs: string[]): string[] { xs.sort(); return xs; }
    export function flags(xs: boolean[]): boolean[] { xs.sort(); return xs; }
    `,
    [
      ...INTS.map((xs): Call => ["ints", xs]),
      ["floats", "[0.5,NaN,-1,1e21,Infinity,10,9]"],
      ["singles", "[0.5,0.25,10,9]"],
      // A character above U+FFFF sorts by its surrogates, before U+FF5E.
      ["texts", '["b","a","B","","ab","\u{ff5e}","\u{1f600}"]'],
      ["flags", "[true,false,true]"],
    ],
  );
});

test("equal elements keep their order", () => {
  agree(
    `
    interface Item { k: i32; n: i32 }
    export function f(xs: Item[]): Item[] { xs.sort((a, b) => a.k - b.k); return xs; }
    `,
    [["f", "[{k:2,n:0},{k:1,n:1},{k:2,n:2},{k:1,n:3},{k:0,n:4}]"]],
  );
});

test("absent elements come last and reach no comparator", () => {
  agree(
    `
    export function text(xs: (i32 | undefined)[]): (i32 | undefined)[] { xs.sort(); return xs; }
    export function constant(xs: (i32 | undefined)[]): (i32 | undefined)[] { xs.sort((a, b) => 0); return xs; }
    export function reverse(xs: (i32 | undefined)[]): (i32 | undefined)[] { return xs.toSorted((a, b) => -1); }
    `,
    ["text", "constant"].flatMap((fn) => ["[undefined,3,undefined,20,1]", "[undefined,undefined]"].map((xs): Call => [fn, xs])),
  );
});

test("an array a comparison could reach, and a fixed array, are sorted as a copy", () => {
  const { text } = agree(
    `
    interface Item { k: i32 }
    export function f(xs: Item[], p: Item, q: Item): Item[] { xs.sort((a, b) => a.k * (p.k > q.k ? p : q).k - b.k); return xs; }
    export function tuple(xs: [i32, i32, i32]): [i32, i32, i32] { xs.sort((a, b) => a - b); return xs; }
    `,
    [["f", "[{k:3},{k:1},{k:2}]", "{k:1}", "{k:0}"], ["tuple", "[3,1,2]"]],
  );
  // The statement runs on the copy: its body cannot reach what it sorts.
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @f
    // CHECK-NEXT: let mut [[COPY:_[0-9]+]]: [Item] = read _0
    // CHECK-NEXT: sortBy [[COPY]]
    // CHECK: _0 = read [[COPY]]
    // CHECK-LABEL: fn @tuple
    // CHECK: [i32] = rt seq.slice(read _0, 0i32, 2147483647i32)
    // CHECK-NEXT: sortBy
    // CHECK: in range(0i32
    `,
  );
});

test("a comparison that is not a number counts as equal", () => {
  agree(`export function f(xs: f64[]): f64[] { xs.sort((a, b) => a - b); return xs; }`, [["f", "[NaN,NaN]"], ["f", "[2,1]"]]);
});

test("a program that sorts text compares text and formats numbers", () => {
  const { text } = lower(`export function f(xs: string[]): void { xs.sort(); } export function g(xs: i32[]): void { xs.sort(); }`);
  expect(text.split("text.format")).toHaveLength(3);
});
