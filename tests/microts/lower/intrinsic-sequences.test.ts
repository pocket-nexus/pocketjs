// Arrays without a callback: reads, new arrays and changes in place. Lowers one program per
// group.

import { expect, test } from "bun:test";
import { expectTrap } from "../interp/run.ts";
import { agree, type Call, lower } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

const ARRAYS = ["[]", "[7]", "[3,1,2,1]"];
const POSITIONS = ["0", "1", "3", "4", "-1", "-4", "-9", "9"];

function over(fn: string, ...rest: readonly (readonly string[])[]): readonly Call[] {
  const tails = rest.reduce<readonly (readonly string[])[]>((done, values) => done.flatMap((args) => values.map((value) => [...args, value])), [[]]);
  return ARRAYS.flatMap((array) => tails.map((tail): Call => [fn, array, ...tail]));
}

// ------------------------------------------------------------------------------------
// Reads
// ------------------------------------------------------------------------------------

test("length, and an element counted from either end", () => {
  const { text } = agree(
    `
    export function size(xs: i32[]): i32 { return xs.length; }
    export function count(xs: i32[]): i32 { return len(xs); }
    export function at(xs: i32[], i: i32): i32 | undefined { return xs.at(i); }
    export function last(xs: i32[]): i32 | undefined { return xs.at(-1); }
    export function third(xs: i32[]): i32 | undefined { return xs.at(2); }
    export function narrow(xs: i32[], i: i8): i32 | undefined { return xs.at(i); }
    export function wide(xs: i32[], i: u32): i32 | undefined { return xs.at(i); }
    export function maybe(xs: (i32 | undefined)[], i: i32): i32 | undefined { return xs.at(i); }
    `,
    [
      ...over("size"),
      ...over("count"),
      ...over("at", POSITIONS),
      ...over("last"),
      ...over("third"),
      ...over("narrow", ["-1", "2"]),
      ...over("wide", ["1", "4294967295"]),
      ...["0", "1", "-1", "5"].map((i): Call => ["maybe", "[1,undefined,3]", i]),
    ],
  );
  // A constant position needs one comparison.
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @last
    // CHECK: let [[N:_[0-9]+]]: i32 = rt seq.length(read _0)
    // CHECK-NEXT: let [[AT:_[0-9]+]]: i32 = add read [[N]], -1i32
    // CHECK-NEXT: let [[INSIDE:_[0-9]+]]: bool = ge read [[N]], 1i32
    // CHECK: if read [[INSIDE]] {
    // CHECK-NEXT: make some i32? { read _0[read [[AT]]] }
    // CHECK-LABEL: fn @third
    // CHECK: lt 2i32, read
    // CHECK: read _0[2i32]
    `,
  );
});

test("searches compare as JavaScript does", () => {
  agree(
    `
    export function has(xs: i32[], x: i32): boolean { return xs.includes(x); }
    export function first(xs: i32[], x: i32): i32 { return xs.indexOf(x); }
    export function last(xs: i32[], x: i32): i32 { return xs.lastIndexOf(x); }
    export function hasFloat(xs: f64[], x: f64): boolean { return xs.includes(x); }
    export function firstFloat(xs: f64[], x: f64): i32 { return xs.indexOf(x); }
    export function lastFloat(xs: f64[], x: f64): i32 { return xs.lastIndexOf(x); }
    export function hasText(xs: string[], x: string): boolean { return xs.includes(x); }
    export function hasMaybe(xs: (i32 | undefined)[], x: i32 | undefined): boolean { return xs.includes(x); }
    `,
    [
      ...["has", "first", "last"].flatMap((fn) => over(fn, ["1", "7", "5"])),
      // `includes` finds NaN and `indexOf` does not.
      ...["hasFloat", "firstFloat", "lastFloat"].flatMap((fn) => ["NaN", "0", "1.5"].map((x): Call => [fn, "[1.5,NaN,-0]", x])),
      ["hasText", '["a","b"]', '"b"'],
      ["hasText", '["a","b"]', '""'],
      ["hasMaybe", "[1,undefined]", "undefined"],
      ["hasMaybe", "[1,2]", "undefined"],
    ],
  );
});

test("new arrays", () => {
  agree(
    `
    export function copied(xs: i32[]): i32[] { return xs.slice(); }
    export function from(xs: i32[], a: i32): i32[] { return xs.slice(a); }
    export function part(xs: i32[], a: i32, b: i32): i32[] { return xs.slice(a, b); }
    export function joined(xs: i32[], ys: i32[]): i32[] { return xs.concat(ys); }
    export function twice(xs: i32[]): i32[] { return xs.concat(xs); }
    export function reversed(xs: i32[]): i32[] { return xs.toReversed(); }
    export function flat(xs: i32[][]): i32[] { return xs.flat(); }
    export function filled(n: i32, x: i32): i32[] { return fill(n, x); }
    export function text(xs: i32[]): string { return xs.join(); }
    export function dashed(xs: string[]): string { return xs.join("-"); }
    export function gaps(xs: (i32 | undefined)[]): string { return xs.join("-"); }
    `,
    [
      ...over("copied"),
      ...over("from", POSITIONS),
      ...over("part", POSITIONS, POSITIONS),
      ...over("joined", ["[]", "[8,9]"]),
      ...over("twice"),
      ...over("reversed"),
      ["flat", "[[1],[],[2,3]]"],
      ["flat", "[]"],
      ["filled", "3", "7"],
      ["filled", "-2", "7"],
      ...over("text"),
      ["dashed", '["a","","b"]'],
      ["gaps", "[1,undefined,2]"],
    ],
  );
});

test("a new array leaves the source as it was", () => {
  agree(
    `
    interface Two { a: i32[]; b: i32[] }
    export function reversed(xs: i32[]): Two { const ys = xs.toReversed(); return { a: xs, b: ys }; }
    export function changed(xs: i32[], i: i32): Two { const ys = xs.with(i, 9); return { a: xs, b: ys }; }
    export function copied(xs: i32[]): Two { const ys = xs.slice(); ys.push(5); return { a: xs, b: ys }; }
    `,
    [...over("reversed"), ...over("changed", POSITIONS), ...over("copied")],
  );
});

test("a new array of a length that is negative stops the program", () => {
  const { call } = lower(`export function f(n: i32): i32[] { return new Array<i32>(n).fill(3); }`);
  expect(call("f", "2")).toBe("[3,3]");
  expectTrap("throw", () => call("f", "-1"));
});

test("with() outside the array stops the program", () => {
  const { call } = lower(`export function f(xs: i32[], i: i32): i32[] { return xs.with(i, 0); }`);
  expectTrap("index-out-of-range", () => call("f", "[1,2]", "2"));
  expectTrap("index-out-of-range", () => call("f", "[1,2]", "-3"));
});

// ------------------------------------------------------------------------------------
// In place
// ------------------------------------------------------------------------------------

test("elements added and removed at the ends", () => {
  agree(
    `
    interface Added { xs: i32[]; n: i32 }
    interface Removed { xs: i32[]; x: i32 | undefined }
    export function pushed(xs: i32[], x: i32): Added { const n = xs.push(x); return { xs, n }; }
    export function unshifted(xs: i32[], x: i32): Added { const n = xs.unshift(x); return { xs, n }; }
    export function popped(xs: i32[]): Removed { const x = xs.pop(); return { xs, x }; }
    export function shifted(xs: i32[]): Removed { const x = xs.shift(); return { xs, x }; }
    export function again(xs: i32[]): i32[] { xs.push(xs.length); xs.push(xs.push(1)); return xs; }
    `,
    [...over("pushed", ["5"]), ...over("unshifted", ["5"]), ...over("popped"), ...over("shifted"), ...over("again")],
  );
});

test("elements added and removed at a position", () => {
  agree(
    `
    interface Removed { xs: i32[]; x: i32 }
    interface Part { xs: i32[]; out: i32[] }
    export function inserted(xs: i32[], i: i32): i32[] { insert(xs, i, 8); return xs; }
    export function removed(xs: i32[], i: i32): Removed { const x = removeAt(xs, i); return { xs, x }; }
    export function without(xs: i32[], i: i32): i32[] { removeAt(xs, i); return xs; }
    export function range(xs: i32[], i: i32, n: i32): Part { const out = xs.splice(i, n); return { xs, out }; }
    export function cut(xs: i32[], n: i32): i32[] { truncate(xs, n); return xs; }
    export function cleared(xs: i32[]): i32[] { clear(xs); return xs; }
    export function turned(xs: i32[]): i32[] { xs.reverse(); return xs; }
    `,
    [
      ...over("inserted", POSITIONS),
      ["removed", "[7]", "0"],
      ["removed", "[3,1,2,1]", "1"],
      ["removed", "[3,1,2,1]", "3"],
      ...over("without", POSITIONS),
      ...over("range", POSITIONS, ["0", "1", "9", "-1"]),
      ...over("cut", ["0", "2", "9", "-1"]),
      ...over("cleared"),
      ...over("turned"),
    ],
  );
});

test("the element that `pop` and `removeAt` of std take out is present, or the program stops", () => {
  const { call } = lower(
    `
    interface Point { x: i32 }
    function one(): i32 { return 1; }
    export function number(xs: i32[]): i32 { return pop(xs); }
    export function text(xs: string[], i: i32): string { return removeAt(xs, i); }
    export function object(xs: Point[]): Point { return pop(xs); }
    export function call(n: i32): i32 { const fs = fill(n, one); return pop(fs)(); }
    export function dropped(xs: i32[], i: i32): i32[] { pop(xs); removeAt(xs, i); return xs; }
    `,
  );
  expect([call("number", "[4,5]"), call("text", '["a","b"]', "1"), call("object", "[{x:3}]"), call("call", "2")]).toEqual(["5", '"b"', "{x:3}", "1"]);
  expectTrap("assert-present", () => call("number", "[]"));
  expectTrap("assert-present", () => call("text", '["a"]', "1"));
  expectTrap("assert-present", () => call("object", "[]"));
  expectTrap("assert-present", () => call("call", "0"));
  // A result that nothing uses can be absent.
  expect([call("dropped", "[]", "0"), call("dropped", "[1,2]", "5"), call("dropped", "[1,2,3]", "0")]).toEqual(["[]", "[1]", "[2]"]);
});

test("windows of an array that are filled and copied", () => {
  agree(
    `
    export function filled(xs: i32[], a: i32, b: i32): i32[] { fillRange(xs, a, b, 5); return xs; }
    export function rect(xs: i32[]): i32[] { fillRect(xs, 1, 3, 2, 2, 0); return xs; }
    export function copied(xs: i32[], to: i32, ys: i32[], from: i32, n: i32): i32[] { copyRange(xs, to, ys, from, n); return xs; }
    export function masked(xs: i32[], ys: i32[]): i32[] { copyRange(xs, 0, ys, 0, 4, 1); return xs; }
    export function moved(xs: i32[], to: i32, from: i32, n: i32): i32[] { copyRange(xs, to, xs, from, n); return xs; }
    export function movedRect(xs: i32[]): i32[] { copyRect(xs, 3, 3, xs, 0, 3, 2, 2); return xs; }
    export function rectFrom(xs: i32[], ys: i32[]): i32[] { copyRect(xs, 0, 3, ys, 1, 2, 2, 2, 7); return xs; }
    `,
    [
      ...over("filled", POSITIONS, POSITIONS),
      ["rect", "[1,1,1,1,1,1,1]"],
      ...["-1", "0", "2"].flatMap((to) => ["-1", "0", "1"].map((from): Call => ["copied", "[1,2,3,4]", to, "[5,6,7]", from, "3"])),
      ["masked", "[9,9,9,9]", "[1,2,1,3]"],
      ["moved", "[1,2,3,4,5]", "1", "0", "4"],
      ["moved", "[1,2,3,4,5]", "0", "1", "4"],
      ["movedRect", "[1,2,3,4,5,6,7,8,9]"],
      ["rectFrom", "[0,0,0,0,0,0]", "[1,7,3,4,5,6]"],
    ],
  );
});

test("a copy inside one array has an operation of its own", () => {
  const { text } = lower(
    `
    interface Board { cells: i32[]; other: i32[] }
    export function same(b: Board): i32[] { copyRange(b.cells, 0, b.cells, 1, 2); return b.cells; }
    export function two(b: Board): i32[] { copyRange(b.cells, 0, b.other, 1, 2); return b.cells; }
    `,
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @same
    // CHECK: seq.copyRangeWithin(read _0.cells, 0i32, 1i32, 2i32, none
    // CHECK-LABEL: fn @two
    // CHECK: seq.copyRange(read _0.cells, 0i32, read _0.other, 1i32, 2i32, none
    `,
  );
});

test("objects as elements", () => {
  agree(
    `
    interface Point { x: i32 }
    interface Two { ps: Point[]; qs: Point[] }
    export function put(ps: Point[], p: Point): Point[] { ps.push(p); ps.unshift(p); return ps; }
    export function taken(ps: Point[]): Point | undefined { return ps.pop(); }
    export function some(n: i32, p: Point): Point[] { const ps = fill(n, p); ps.reverse(); return ps; }
    export function apart(ps: Point[]): Two { const qs = copy(ps); qs.push({ x: 1 }); return { ps, qs }; }
    export function replaced(ps: Point[], p: Point): Point[] { return ps.with(0, p); }
    `,
    [
      ["put", "[{x:1}]", "{x:2}"],
      ["taken", "[{x:1},{x:2}]"],
      ["taken", "[]"],
      ["some", "2", "{x:3}"],
      ["apart", "[{x:5}]"],
      ["replaced", "[{x:1},{x:2}]", "{x:9}"],
    ],
  );
});
