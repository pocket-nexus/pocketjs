// Functions as arguments whose target is known: each gives an instance of the callee, and
// a captured variable is an argument. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("a lambda that assigns what it captures, through one and two higher-order functions", () => {
  const { text } = agree(
    `
    function times(n: i32, f: (i: i32) => void): void { for (let i: i32 = 0; i < n; i++) f(i); }
    function grid(n: i32, f: (x: i32, y: i32) => void): void { times(n, (y) => { times(n, (x) => f(x, y)); }); }
    export function one(n: i32): i32 { let sum: i32 = 0; times(n, (i) => { sum += i; }); return sum; }
    export function two(n: i32): i32[] { let sum: i32 = 0; const seen: i32[] = []; grid(n, (x, y) => { sum += x * y; if (x === y) seen.push(x); }); return [sum, ...seen]; }
    export function object(n: i32): i32[] { const box = { v: n, log: [0] }; times(3, (i) => { box.v += i; box.log[0]! += box.v; }); return [box.v, ...box.log]; }
    export function named(n: i32): i32 { let sum: i32 = 0; const add = (i: i32): void => { sum += i; }; add(5); times(n, add); add(sum); return sum; }
    `,
    [["one", "4"], ["two", "3"], ["object", "1"], ["named", "3"]],
  );
  expectMir(
    text,
    `
    // The variable is a mut argument; no cell and no closure value is made for it.
    // CHECK-LABEL: fn @one(
    // CHECK: call @"times[one.lambda]"(read [[SUM:_[0-9]+]], read _0)
    // CHECK-NEXT: return read [[SUM]]
    `,
  );
  expect(text).not.toContain("sum ");
});

test("a value is computed through a function argument", () => {
  agree(
    `
    const apply = (v: i32, f: (v: i32) => i32): i32 => f(v);
    const twice = (v: i32, f: (v: i32) => i32): i32 => f(f(v));
    const negate = (v: i32): i32 => -v;
    const compose = (v: i32, f: (v: i32) => i32, g: (v: i32) => i32): i32 => g(f(v));
    export function run(n: i32): i32[] { return [apply(n, negate), twice(n, (v) => v * n), compose(n, (v) => v + 1, negate), apply(n, (v) => twice(v, (w) => w + v))]; }
    export function optional(n: i32): i32[] { const call = (v: i32, f?: (v: i32) => i32): i32 => f?.(v) ?? -1; return [call(n), call(n, negate)]; }
    export function returned(n: i32): i32 { const pick = (v: i32, f: (v: i32) => i32 | undefined): i32 => { const r = f(v); if (r === undefined) return 0; return r; }; return pick(n, (v) => { if (v > 2) return v; return undefined; }); }
    `,
    [
      ["run", "3"],
      ["optional", "3"],
      ["returned", "2"],
      ["returned", "3"],
    ],
  );
});

test("callbacks of array operations are expanded where they are called", () => {
  const { text } = agree(
    `
    interface P { x: i32; on: boolean }
    export function capture(xs: i32[], k: i32): i32[] { let n: i32 = 0; const r = xs.filter((x) => { n += 1; if (x === k) return false; return x > 0; }).map((x, i) => x * 10 + i + n); return r; }
    export function write(ps: P[]): P[] { ps.forEach((p, i) => { if (i === 1) return; p.x += 1; p.on = !p.on; }); return ps; }
    export function nested(rows: i32[][], k: i32): i32[] { return rows.map((row) => row.reduce((sum, x) => sum + x * k, 0)); }
    export function inner(rows: i32[][]): boolean { return rows.some((row) => row.some((x) => { for (const y of row) if (y === x + 1) return true; return false; })); }
    export function assigned(xs: i32[]): i32[] { return xs.map((x) => { x += 1; return x * x; }); }
    `,
    [
      ["capture", "[1,2,-1,3]", "2"],
      ["write", "[{x:1,on:true},{x:2,on:true},{x:3,on:false}]"],
      ["nested", "[[1,2],[],[3]]", "2"],
      ["inner", "[[1,3],[5,6]]"],
      ["inner", "[[1,3]]"],
      ["assigned", "[1,2]"],
    ],
  );
  expectMir(
    text,
    `
    // An early return of the callback leaves the block of this element.
    // CHECK-LABEL: fn @write.value(
    // CHECK: :p: &mut P{{.*}} in each read _0 {
    // CHECK: block [[ONE:'l[0-9]+]] {
    // CHECK: break [[ONE]]
    `,
  );
});
