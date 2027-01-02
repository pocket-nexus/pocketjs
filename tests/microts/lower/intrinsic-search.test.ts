// Searches with a callback: `find` and its relatives, `some` and `every`, and the elements
// they give as locations. Lowers one program per group.

import { expect, test } from "bun:test";
import { agree, type Call, lower } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const ARRAYS = ["[]", "[1]", "[5,2,6,3]", "[-1,7,7]"];
const NAMES = ["find", "findLast", "findIndex", "findLastIndex", "some", "every"];

const calls = (...fns: readonly string[]): readonly Call[] => fns.flatMap((fn) => ARRAYS.map((xs): Call => [fn, xs, "4"]));

function resultOf(name: string): string {
  return name === "some" || name === "every" ? "boolean" : name.endsWith("Index") ? "i32" : "i32 | undefined";
}

test("an inline callback, a named function and a callback with a block body", () => {
  const source = NAMES.map(
    (name) => `
    export function ${name}(xs: i32[], k: i32): ${resultOf(name)} { return xs.${name}((x) => x > k); }
    export function ${name}Named(xs: i32[], k: i32): ${resultOf(name)} { return xs.${name}(large); }
    export function ${name}Block(xs: i32[], k: i32): ${resultOf(name)} { return xs.${name}((x, i) => { if (i === 0) return false; return x > k; }); }
    `,
  );
  agree(`function large(x: i32): boolean { return x > 4; } ${source.join("\n")}`, calls(...NAMES.flatMap((name) => [name, `${name}Named`, `${name}Block`])));
});

test("a search visits no element after the one it accepts", () => {
  const source = NAMES.map(
    (name) => `
    interface R${name} { r: ${resultOf(name)}; n: i32 }
    export function ${name}(xs: i32[], k: i32): R${name} { let n: i32 = 0; const r = xs.${name}((x) => { n += 1; return x > k; }); return { r, n }; }
    `,
  );
  agree(source.join("\n"), calls(...NAMES));
});

test("elements that can be absent", () => {
  agree(
    `
    export function at(xs: (i32 | undefined)[], i: i32): i32 | undefined { return xs.find((x, j) => j === i); }
    export function last(xs: (i32 | undefined)[], i: i32): i32 | undefined { return xs.findLast((x, j) => j < i); }
    `,
    ["at", "last"].flatMap((fn) => ["0", "1", "2", "7"].map((i): Call => [fn, "[1,undefined,3]", i])),
  );
});

test("a found object as a value, and as a name of the element", () => {
  const { text } = agree(
    `
    interface Point { x: i32; y: i32 }
    export function first(ps: Point[], k: i32): Point | undefined { return ps.find((p) => p.x === k); }
    export function last(ps: Point[], k: i32): Point | undefined { return ps.findLast((p) => p.x === k); }
    export function end(ps: Point[], k: i32): Point | undefined { return ps.at(k); }
    export function named(ps: Point[], k: i32): Point[] { const p = ps.find((q) => q.x === k); if (p !== undefined) p.y = 9; return ps; }
    export function namedLast(ps: Point[], k: i32): Point[] { const p = ps.findLast((q) => q.x === k); if (p !== undefined) p.y = 9; return ps; }
    export function namedAt(ps: Point[], k: i32): Point[] { const p = ps.at(k); if (p !== undefined) p.y = 9; return ps; }
    `,
    ["first", "last", "end", "named", "namedLast", "namedAt"].flatMap((fn) => ["1", "2", "-1"].map((k): Call => [fn, "[{x:1,y:1},{x:2,y:2},{x:1,y:3}]", k])),
  );
  // The position is searched, and the write goes to the element.
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @named
    // CHECK: let mut [[FOUND:_[0-9]+]]:found: i32 = -1i32
    // CHECK-NEXT: for
    // CHECK-NOT: make some
    // CHECK: [[FOUND]] = read
    // CHECK-NEXT: break
    // CHECK: [[AT:_[0-9]+]]:at: i32 = read [[FOUND]]
    // CHECK: _0[read [[AT]]].y = 9i32
    `,
  );
});

test("a search that removes elements skips what is gone", () => {
  // `findIndex` of JavaScript visits the removed positions with undefined: the callback has no other effect then.
  agree(
    `
    interface R { xs: i32[]; r: i32 }
    export function index(xs: i32[], k: i32): R { const r = xs.findIndex((x) => { if (x === 1) xs.pop(); return x === k; }); return { xs, r }; }
    export function some(xs: i32[], k: i32): R { let n: i32 = 0; xs.some((x) => { xs.pop(); n += 1; return x === k; }); return { xs, r: n }; }
    export function every(xs: i32[], k: i32): R { let n: i32 = 0; xs.every((x) => { xs.push(x); n += x; return x !== k; }); return { xs, r: n }; }
    `,
    ["index", "some", "every"].flatMap((fn) => ["[1,2,3,4,5]", "[]"].flatMap((xs) => ["2", "4", "9"].map((k): Call => [fn, xs, k]))),
  );
});

test("a search stops with a jump out of the loop", () => {
  const { text } = lower(`export function f(xs: i32[]): boolean { return xs.some((x) => x > 1); }`);
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @f
    // CHECK: let mut [[R:_[0-9]+]]:result: bool = false
    // CHECK-NEXT: for
    // CHECK: if read
    // CHECK-NEXT: [[R]] = true
    // CHECK-NEXT: break
    // CHECK: return read [[R]]
    `,
  );
  expect(text).not.toContain("seq.length");
});

test("the location of a found object needs an array that stays as it is", () => {
  const source = (change: string) => `
    interface P { x: i32 }
    export function f(ps: P[]): P[] { const q = ps.find((p) => { ${change} return p.x > 1; }); if (q !== undefined) q.x = 9; return ps; }
  `;
  agree(source("ps.push({ x: 0 });"), [["f", "[{x:1},{x:2}]"]]);
  expect(() => lower(source("ps.reverse();"))).toThrow("MT7030");
});
