// Operations on whole values, those of the host, and the table of all intrinsics.

import { expect, test } from "bun:test";
import { INTRINSICS, isIntrinsicId } from "../../../microts/compiler/hir/intrinsics.ts";
import { LOWERINGS } from "../../../microts/compiler/lower/intrinsics.ts";
import { RecordingHost } from "../interp/run.ts";
import { agree, type Call, lower } from "./intrinsic-kit.ts";

test("every intrinsic has a lowering and no other name has one", () => {
  const names = Object.keys(LOWERINGS);
  expect(names.toSorted()).toEqual(Object.keys(INTRINSICS).toSorted());
  for (const name of names) expect(isIntrinsicId(name) ? typeof LOWERINGS[name] : name).toBe("function");
});

test("a copy is a value of its own", () => {
  agree(
    `
    interface Point { x: i32; n: i32[] }
    interface Two { a: Point; b: Point }
    export function f(p: Point): Two { const q = copy(p); q.x = 9; q.n.push(1); return { a: p, b: q }; }
    export function back(p: Point): Two { const q = copy(p); p.x = 9; p.n.push(1); return { a: p, b: q }; }
    export function number(x: i32): i32 { return copy(x); }
    `,
    [["f", "{x:1,n:[]}"], ["back", "{x:1,n:[2]}"], ["number", "3"]],
  );
});

test("structural equality", () => {
  const values = ["{x:1,n:[1,2]}", "{x:1,n:[1]}", "{x:2,n:[1,2]}"];
  agree(
    `
    interface Point { x: i32; n: i32[] }
    export function points(a: Point, b: Point): boolean { return equals(a, b); }
    export function texts(a: string, b: string): boolean { return equals(a, b); }
    export function parts(a: Point, b: Point): boolean { return equals(a.n, b.n); }
    `,
    [...["points", "parts"].flatMap((fn) => values.flatMap((a) => values.map((b): Call => [fn, a, b]))), ["texts", '"a"', '"a"'], ["texts", '"a"', '"b"']],
  );
});

test("the bytes of a file are one static", () => {
  const { program, text } = lower(`
    export function a(): i32 { return embedBytes("./a.bin").length; }
    export function b(): i32 { return embedBytes("./a.bin").length + embedBytes("./b.bin").length; }
  `);
  expect([...program.statics].map(({ value }) => (value.kind === "bytes" ? value.path : value.kind))).toHaveLength(2);
  expect(text).toContain("seq.length(read static");
});

test("a log has a space between two values", () => {
  const host = new RecordingHost();
  const { call } = lower(`export function f(a: i32, b: string, c: boolean): void { console.log(a, b, c); console.log(b); console.log(); }`, { host });
  call("f", "1", '"x"', "true");
  expect(host.logs).toEqual(["1 x true", "x", ""]);
});

test("a log evaluates its values in order, before it prints", () => {
  const host = new RecordingHost();
  const { call } = lower(
    `
    let n: i32 = 0;
    function next(): i32 { n += 1; console.log("next"); return n; }
    export function f(): void { console.log(n, next(), n, next()); }
    `,
    { host },
  );
  call("f");
  expect(host.logs).toEqual(["next", "next", "0 1 1 2"]);
});

test("the random source and the clock", () => {
  const host = new RecordingHost({ randoms: [0.25, 0.5], clock: 1234 });
  const { call } = lower(`export function random(): f64 { return Math.random() + Math.random() * 2; } export function now(): f64 { return Date.now(); }`, { host });
  expect([call("random"), call("now")]).toEqual(["1.25", "1234"]);
});
