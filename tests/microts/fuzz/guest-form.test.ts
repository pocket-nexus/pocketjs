// The script the guest runs for the text of a program.

import { describe, expect, test } from "bun:test";
import { guestFormOf } from "../../../microts/compiler/testing/fuzz/guest-form.ts";
import { type GuestOutcome, runGuest } from "../../../microts/compiler/testing/fuzz/guest-script.ts";
import { jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";

const formOf = (source: string): string => guestFormOf(source).script;
const run = (body: string, before = ""): GuestOutcome => runGuest(jobOfSource(`${before}\nexport function case_a(): unknown { ${body} }`));
const linesOf = (body: string, before?: string): readonly string[] | string => {
  const outcome = run(body, before);
  return outcome.kind === "observed" ? outcome.lines : outcome.reason;
};

describe("the form of a program", () => {
  test("has no module syntax, and lists the case functions in order", () => {
    const { script, cases } = guestFormOf(`import type { i32 } from "std";\nexport const x: i32 = 1;\nexport function case_b() {}\nfunction case_c() {}\nexport function case_a() {}\nexport function other() {}`);
    expect(cases).toEqual(["case_b", "case_a"]);
    expect(script).not.toContain("import");
    expect(script).not.toContain("export");
  });

  for (const [source, form] of [
    // Each body counts its operations, those of the head of its loop included.
    ["for (const x of xs) f(x);", "for (const x of xs) { $tick(3); f(x); }"],
    ["while (a) { b(); }", "while (a) { $tick(4); b(); }"],
    ["do b(); while (a);", "do { $tick(3); b(); } while (a);"],
    ["const f = (n: number): number => f(n);", "const f = (n: number): number => ($enter(2), $leave(f(n)));"],
    ["class C { get m() { return 1; } constructor() { this.n = 1; } }", "class C { get m() { $enter(3); try { return 1; } finally { $leave(); } } constructor() { $enter(6); try { this.n = 1; } finally { $leave(); } } }"],
    // The body of a loop is counted by the loop, and the fields of a class by each `new`.
    ["function f() { for (let i = 0; i < n; i++) { g(i + 1); } }", "function f() { $enter(3); try { for (let i = 0; i < n; i++) { $tick(8); g($made(i + 1)); } } finally { $leave(); } }"],
    ["class C { a = [1, 2]; f() { new C(); } }", "class C { a = [1, 2]; f() { $enter(6); try { new C(); } finally { $leave(); } } }"],
    // An asserted value is tested, except in a place that is assigned, in a chain and in the call of a method.
    ["a.b!.c!.d = e!;", "$some($some(a.b).c).d = $some(e);"],
    ["[a!, b.c!] = d;", "[a, b.c] = d;"],
    ["a?.b!.c;", "a?.b.c;"],
    ["a.f!(1); g!(1);", "a.f(1); $some(g)(1);"],
    // Where the assignment reads the old value, that one is tested.
    ["xs[0]!++;", "$at(xs, 0, true).v++;"],
    ["o.n!++;", '$at(o, "n", true).v++;'],
    ["o! += 1;", "($some(o), o += $made(1));"],
    // An assigned element has a place inside of the array, in every form of assignment.
    ["xs[i] = y = ys[0]!;", "$at(xs, i).v = y = $some(ys[0]);"],
    ["a.b[i]![j]! = 1;", "$at($some(a.b[i]), j).v = 1;"],
    ["xs[0] -= 1; xs[0] ??= 1;", "$at(xs, 0).v -= 1; $at(xs, 0).v ??= 1;"],
    ["[xs[1], { a: xs[2] }, ...xs[3]] = ys;", "[$at(xs, 1).v, { a: $at(xs, 2).v }, ...$at(xs, 3).v] = ys;"],
    ["({ a: xs[1], ...xs[2] } = o);", "({ a: $at(xs, 1).v, ...$at(xs, 2).v } = o);"],
    ["for (xs[3] of ys) {}", "for ($at(xs, 3).v of ys) { $tick(4);}"],
    // What an expression makes is counted once, and text that grows counts what is appended.
    ["a + b + (c + d);", "$made(a + b + (c + d));"],
    ["s += t;", "s += $made(t);"],
    ["s += a + b; s += `a${b}`;", "s += $made(a + b); s += $made(`a${b}`);"],
    ["`a${b}`; tag`a${b}`;", "$made(`a${b}`); tag`a${b}`;"],
    ["xs.concat(ys).length;", "$made(xs.concat(ys)).length;"],
    ["xs?.slice(1).length;", "xs?.slice(1).length;"],
    ["xs?.slice(1);", "$made(xs?.slice(1));"],
    ["[...a, b]; [a, b]; f(...a);", "$made([...a, b]); [a, b]; f(...$made(a));"],
    ["xs.push(1); xs.a.splice(1, 2);", "$passed(xs).push(1); $made($passed(xs.a).splice(1, 2));"],
    ["fill(3, 1); f(3, 1);", "$made(fill(3, 1)); f(3, 1);"],
    // The functions of the standard library are values of the script.
    ['import { i32, map as m, type X } from "@pocketjs/framework/solid/std"; export {};', "const { i32, map: m } = $std; ;"],
    ["enum E { A = 1 + 2 } type T = `a${string}`;", "enum E { A = 1 + 2 } type T = `a${string}`;"],
  ] as const) {
    test(source, () => expect(formOf(source)).toBe(form));
  }
});

describe("the form keeps the values of JavaScript", () => {
  test("results of the rewritten expressions", () => {
    expect(linesOf("const xs = [1, 2]; const y = (xs[2] = 3); xs[0]!++; return [y, xs, xs.slice(1), `${xs.length}` + 1];")).toEqual(['result case_a [3,[2,2,3],[2,3],"31"]']);
    expect(linesOf("const o: { a?: { b: number[] } } = {}; return [o.a?.b.slice(1).length, o.a?.b!.length];")).toEqual(["result case_a [undefined,undefined]"]);
    expect(linesOf("return [new C().m!(), new C().n];", "class C { n = 2; m?() { return this.n; } }")).toEqual(["result case_a [2,2]"]);
  });

  test("and traps where native code does", () => {
    for (const body of [
      "const xs: number[] = []; return xs[0]!;",
      "const o: { n: number | null } = { n: null }; o.n!; return 1;",
      "const xs: number[] = []; xs[0]!++; return xs;",
      "const o: { n?: number } = {}; o.n! += 1; return o;",
      "let n: number | undefined; const read = (): void => { n! -= 1; }; read(); return n;",
      "const xs = [1]; xs[2] = 1; return xs;",
      "const xs = [1]; [xs[2]] = [1]; return xs;",
      "const xs = [1]; for (xs[2] of [1]) {} return xs;",
      "const xs = [1]; xs[-1] = 1; return xs;",
    ]) {
      expect([body, linesOf(body)]).toEqual([body, ["trap case_a"]]);
    }
  });

  test("and does not where it does not", () => {
    for (const [body, result] of [
      ["const xs = [1]; xs[1] = 2; [xs[2], xs[0]] = [3, 4]; return xs;", "[4,2,3]"],
      ["const xs = [1]; for (xs[1] of [5, 6]) {} return xs;", "[1,6]"],
      ["const xs: (number | undefined)[] = [undefined]; xs[0]! = 2; xs[0]!++; return xs;", "[3]"],
      ["const o: { n: number | null } = { n: null }; o.n ??= 4; return o.n!;", "4"],
    ] as const) {
      expect(linesOf(body)).toEqual([`result case_a ${result}`]);
    }
  });

  test("the operands run in the order of JavaScript", () => {
    const before = 'let log = ""; const at = <T>(name: string, value: T): T => { log += name; return value; };';
    expect(linesOf('const xs = [1, 2]; at("a", xs)[at("b", 1)] = at("c", 3); [at("d", xs)[at("e", 0)]] = [at("f", 4)]; return log;', before)).toEqual(['result case_a "abcfde"']);
    expect(linesOf("const f = () => { xs = [7]; return 1; }; let xs = [1]; const ys = xs; xs[0] += f(); return [xs, ys];")).toEqual(["result case_a [[7],[2]]"]);
  });

  test("a function that ends with an error is left", () => {
    const outcome = run("for (let i = 0; i < 9; i++) { try { f(); } catch {} } return 1;", "const g = (): number => { throw new Error(); }; function f(): number { return g(); }");
    expect(outcome.depth).toBe(3);
  });

  test("a handwritten program without an end is excluded", () => {
    for (const body of ["for (;;);", "const f = (): number => f(); return f();", "let xs = [1]; for (const x of xs) xs.push(x);", "let xs = [1]; for (;;) xs = xs.concat(xs);", 'let s = "ab"; while (true) s = s.replaceAll("a", s);']) {
      expect(linesOf(body)).toBe("no end");
    }
  });
});
