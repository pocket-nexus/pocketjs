// Object, array and tuple literals, spreads and conversions of literals. Lowers one program
// per group.

import { test } from "bun:test";
import { agree, type Call } from "./intrinsic-kit.ts";
import { expectMir } from "./kit.ts";

test("constants of each type", () => {
  agree(
    `
    type Level = 1 | 2 | 4;
    type Name = "a" | "b";
    interface All { i: i32; f: f64; s: string; b: boolean; l: Level; n: Name; u: i32 | undefined; t: [i32, string]; e: i32[] }
    export function all(): All { return { i: -3, f: 2.5, s: "q\\"\\n", b: true, l: 4, n: "b", u: undefined, t: [1, "x"], e: [] }; }
    `,
    [["all"]],
  );
});

test("the parts of an object literal are evaluated in order, and a later one wins", () => {
  const { text } = agree(
    `
    interface P { x: i32; y: i32; z: i32 }
    const log: string[] = [];
    const t = (name: string, v: i32): i32 => { log.push(name); return v; };
    const make = (name: string, v: i32): P => { log.push(name); return { x: v, y: v, z: v }; };
    export function order(): string { const p: P = { z: t("z", 1), x: t("x", 2), y: t("y", 3) }; return \`\${p.x}\${p.y}\${p.z} \${log.join("")}\`; }
    export function before(p: P): P { return { ...p, y: 9 }; }
    export function twice(p: P, q: P): P { return { ...p, ...q, z: 5 }; }
    export function calls(): string { const p: P = { ...make("a", 1), ...make("c", 3), y: t("b", 2), x: t("d", 4) }; return \`\${p.x}\${p.y}\${p.z} \${log.join("")}\`; }
    `,
    [["order"], ["before", "{x:1,y:2,z:3}"], ["twice", "{x:1,y:2,z:3}", "{x:4,y:5,z:6}"], ["calls"]],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @before
    // CHECK: make struct P { x = read _0.x, y = 9i32, z = read _0.z }
    `,
  );
});

test("a property that is absent in a spread object leaves the earlier value", () => {
  agree(
    `
    interface O { a: i32; b: string; c?: i32 }
    interface Part { a?: i32; b?: string; c?: i32 }
    export function merge(o: O, p: Part): O { return { ...o, ...p }; }
    export function defaults(p: Part): O { return { a: 1, b: "d", ...p }; }
    export function short(a: i32): O { return { a, b: "s" }; }
    `,
    [
      ["merge", '{a:1,b:"x"}', "{}"],
      ["merge", '{a:1,b:"x",c:4}', "{a:2,c:3}"],
      ["merge", '{a:1,b:"x"}', '{b:"y"}'],
      ["defaults", "{}"],
      ["defaults", "{a:5,c:6}"],
      ["short", "3"],
    ],
  );
});

test("arrays with spreads", () => {
  const { text } = agree(
    `
    interface P { x: i32 }
    export function list(a: i32, b: i32): i32[] { return [a, b, a + b]; }
    export function all(xs: i32[]): i32[] { return [...xs]; }
    export function between(xs: i32[], ys: i32[]): i32[] { return [0, ...xs, -1, ...ys, 5]; }
    export function objects(ps: P[]): P[] { return [...ps, { x: 9 }, ...ps]; }
    export function optional(xs: i32[]): (i32 | undefined)[] { return [undefined, ...xs]; }
    export function independent(ps: P[]): P[][] { const c = ps.map((p) => ({ ...p })); const d = [...c]; d.push({ x: 1 }); return [c, d]; }
    export function growing(): i32[] { const xs: i32[] = [1]; const grow = (): i32 => { xs.push(5); return 0; }; return [...xs, grow(), ...xs]; }
    `,
    [
      ["list", "1", "2"],
      ["all", "[]"],
      ["all", "[3,4]"],
      ["between", "[1,2]", "[]"],
      ["between", "[]", "[7]"],
      ["objects", "[{x:1}]"],
      ["optional", "[1,2]"],
      ["independent", "[{x:1}]"],
      ["growing"],
    ],
  );
  expectMir(
    text,
    `
    // CHECK-LABEL: fn @list
    // CHECK: array<i32>[read _0, read _1, read _2]
    // CHECK-LABEL: fn @between
    // CHECK: in each read _0 {
    // CHECK: seq.push
    `,
  );
});

test("tuples, of several types and of one type", () => {
  const { text } = agree(
    `
    type Pair = [i32, i32];
    export function mixed(a: i32, s: string): [i32, string, boolean] { return [a, s, a > 0]; }
    export function same(a: i32): Pair { return [a, a + 1]; }
    export function parts(p: Pair, q: [string, f64]): string { const [a, b] = p; const [s, x] = q; return \`\${a}\${b}\${s}\${x}\`; }
    export function at(p: Pair, i: i32): i32 | undefined { return p[i]; }
    `,
    [["mixed", "1", '"s"'], ["same", "4"], ["parts", "[1,2]", '["s",0.5]'], ...["0", "1", "2", "-1"].map((i): Call => ["at", "[5,6]", i])],
  );
  expectMir(text, `// CHECK-LABEL: fn @mixed\n// CHECK: make tuple (i32, str, bool) { read _0, read _1, read _2 }`);
});

test("values of a union, and a value that widens", () => {
  agree(
    `
    type Shape = { kind: "circle"; r: f64 } | { kind: "box"; w: i32; h: i32 } | { kind: "none" };
    type Solid = { kind: "circle"; r: f64 } | { kind: "box"; w: i32; h: i32 };
    type Few = "a" | "b";
    type Many = "b" | "c" | "a";
    interface Wide { x: i32; y: i32; extra: string }
    interface Narrow { y: i32; x: i32 }
    export function circle(r: f64): Shape { return { kind: "circle", r }; }
    export function wider(s: Solid): Shape { return s; }
    export function member(w: i32): Shape { const box: { kind: "box"; w: i32; h: i32 } = { kind: "box", w, h: 2 }; return box; }
    export function names(few: Few): Many { return few; }
    export function nameList(few: Few[]): Many[] { return [...few]; }
    export function width(w: Wide): Narrow { return w; }
    export function float(n: i32): f64 { return f64(n) + 0.5; }
    export function wrapped(n: i32): i32 | undefined { return n; }
    `,
    [
      ["circle", "1.5"],
      ["wider", '{kind:"box",w:1,h:2}'],
      ["wider", '{kind:"circle",r:2}'],
      ["member", "3"],
      ["names", '"a"'],
      ["names", '"b"'],
      ["nameList", '["b","a"]'],
      ["float", "2"],
      ["wrapped", "2"],
    ],
  );
});

test("an object of a wider type has the properties of the narrower one", () => {
  // JavaScript keeps the extra property, so the source reads the two that the type has.
  agree(
    `
    interface Wide { x: i32; y: i32; extra: string }
    interface Narrow { y: i32; x: i32 }
    const sum = (n: Narrow): i32 => n.x * 10 + n.y;
    export function argument(w: Wide): i32 { return sum(w); }
    export function result(w: Wide): i32[] { const n: Narrow = { ...w }; return [n.x, n.y]; }
    `,
    [
      ["argument", '{x:1,y:2,extra:"e"}'],
      ["result", '{x:1,y:2,extra:"e"}'],
    ],
  );
});
