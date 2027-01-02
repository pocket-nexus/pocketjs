// The positions of elements: what an operation on an array, an assignment to an integer
// variable and a call leave of what is known about them, and the ends of the two searches
// that follow positions, between the calls of the host and behind a write.

import { describe, expect, test } from "bun:test";
import { analyse } from "./alias-kit.ts";

const TYPES = "interface P { n: i32 } interface Box { v: P } const keep: Box = { v: { n: 0 } }; const prev: Box = { v: { n: 0 } }; ";

/** The first line of the source is line 1. */
function program(...lines: readonly string[]): ReturnType<typeof analyse> {
  return analyse(TYPES + lines.join("\n"));
}

const three = "const xs: P[] = [{ n: 1 }, { n: 2 }, { n: 3 }];";

/** The errors of a function with these statements on lines of their own, from line 2 on. */
function errors(...statements: readonly string[]): readonly string[] {
  return program("export function main(): i32 {", ...statements, "return xs[0]!.n + keep.v.n; }").errors;
}

describe("elements move", () => {
  test("the other names of a removed element have the positions after the removal", () => {
    const twice = "const a: P = { n: 1 }; const xs: P[] = [a, a, { n: 7 }];";
    expect(errors(twice, "const t = xs.shift()!;", "xs[1] = { n: 3 };", "t.n = 5;")).toEqual([expect.stringMatching(/^MT7030 5: t.n = 5/)]);
    expect(errors(twice, "const t = xs.shift()!;", "xs[0] = { n: 3 };", "t.n = 5;")).toEqual([]);
  });

  test("an element that is appended to its own array", () => {
    expect(errors(three, "xs[xs.length] = xs[xs.length - 1]!;", "xs.at(-2)!.n = 5;")).toHaveLength(1);
    expect(errors(three, "xs[xs.length] = xs[xs.length - 1]!;", "xs.at(-3)!.n = 5;")).toEqual([]);
    expect(errors(three, "xs.push(xs[0]!);", "xs.pop();", "xs[0]!.n = 5;")).toEqual([]);
  });

  test("a splice at the end removes at most what is there", () => {
    expect(errors(three, "keep.v = xs.at(-3)!;", "xs.splice(-1, 5);", "xs.at(-2)!.n = 5;")).toHaveLength(1);
    expect(errors(three, "keep.v = xs.at(-1)!;", "xs.splice(-1, 5);", "xs.at(-1)!.n = 5;")).toEqual([]);
  });

  test("a splice that replaces the last element leaves the others where they are", () => {
    expect(errors(three, "keep.v = xs.at(-2)!;", "xs.splice(-1, 1, { n: 4 });", "xs.at(-2)!.n = 5;")).toHaveLength(1);
    expect(errors(three, "keep.v = xs.at(-2)!;", "xs.splice(-1, 1, { n: 4 });", "xs.at(-1)!.n = 5;")).toEqual([]);
  });

  test("a function keeps an element and then moves the elements", () => {
    const a = program("function f(p: Box, ys: P[]): void { keep.v = p.v; ys.unshift({ n: 0 }); }", "export function main(): i32 { const ys: P[] = [{ n: 1 }];", "f({ v: ys[0]! }, ys);", "ys[1]!.n = 5;", "return keep.v.n; }");
    expect(a.errors).toEqual(["MT7030 4: ys[1]!.n = 5 | 3: f({ v: ys[0]! }, ys)"]);
  });

  test("the element a swap-remove takes out has one name, also when it was the last one", () => {
    const a = program(
      "function rm(xs: P[], i: i32): P { const r = xs[i]!; xs[i] = xs[xs.length - 1]!; xs.pop(); return r; }",
      `export function main(): i32 { ${three} const r = rm(xs, 2); r.n = 50; return xs[0]!.n; }`,
    );
    expect(a.errors).toEqual([]);
  });

  test("the last element leaves its slot where a swap-remove replaces an element, and not where it appends", () => {
    const a = program("export function main(xs: P[], i: i32): void { xs[i] = xs[xs.length - 1]!; xs.pop(); }");
    expect(a.errors).toEqual([]);
    expect(a.reads("xs[xs.length - 1]")).toEqual(["takeToReplace"]);
    // Without the removal the array has the object twice, and here its slot is overwritten whatever the index is.
    expect(program("export function main(xs: P[], i: i32): void { xs[i] = xs[xs.length - 1]!; }").reads("xs[xs.length - 1]")).toEqual(["read"]);
    expect(program("export function main(xs: P[], i: i32): void { xs[i] = xs[0]!; xs[0] = { n: 1 }; }").isTaken("xs[0]")).toBe(true);
  });

  test("a value stays in its place while something below it is written", () => {
    const moved = (...between: string[]): boolean =>
      program("interface L { ps: P[] } const g: L[] = [{ ps: [{ n: 1 }] }]; function set(): void { g[0]!.ps[0]!.n = 4; }", "export function main(): i32 { const all: L[] = [g[0]!]; const n = all.length;", ...between, "g[0] = { ps: [] }; return n; }").isTaken("g[0]");
    expect(moved()).toBe(true);
    expect(moved("g[0]!.ps[0]!.n = 4;")).toBe(false);
    expect(moved("g[0]!.ps.push({ n: 2 });")).toBe(false);
    expect(moved("set();")).toBe(false);
  });
});

describe("the variable of a position", () => {
  test("a position below zero counts from the end", () => {
    const at = "const i: i32 = -1;";
    expect(errors(three, at, "keep.v = xs.at(i)!;", "xs[2]!.n = 5;")).toHaveLength(1);
    expect(errors(three, at, "keep.v = xs[0]!;", "xs.splice(i, 1);", "xs[0]!.n = 5;")).toHaveLength(1);
    // An index is not counted from the end.
    expect(errors(three, "const i: i32 = 1;", "keep.v = xs.at(i)!;", "xs[2]!.n = 5;")).toEqual([]);
  });

  test("a loop over integers gives its variable another value in each round", () => {
    const body = "prev.v = keep.v; xs[k] = { n: 10 }; keep.v = xs[k]!;";
    expect(errors(three, `for (const k of [0, 1]) { ${body} }`, "prev.v.n = 5;")).toHaveLength(1);
    expect(errors(three, `[0, 1].forEach((k) => { ${body} });`, "prev.v.n = 5;")).toHaveLength(1);
    expect(errors(three, "for (const k of [0, 1]) { const x = xs[k]!; xs[k] = { n: 10 }; x.n = 1; }")).toEqual([]);
  });

  test("a callee that assigns the variable of the position of its result", () => {
    const a = program("const xs: P[] = [{ n: 1 }, { n: 2 }];", "export function main(): i32 { let i: i32 = 0; const pick = (k: i32): P => { i = i + 1; return xs[k]!; };", "keep.v = pick(i);", "xs[i] = { n: 100 };", "keep.v.n = 5;", "return xs[0]!.n; }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 5: keep.v.n = 5/)]);
  });

  test("an argument has the value from before the next argument", () => {
    const a = program("function pick(list: P[], k: i32, _o: i32): P { return list[k]!; }", "export function main(): i32 { const xs: P[] = [{ n: 1 }, { n: 2 }]; let i: i32 = 0;", "keep.v = pick(xs, i, ++i);", "xs[i] = { n: 100 };", "keep.v.n = 5;", "return xs[0]!.n; }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 5: keep.v.n = 5/)]);
  });

  test("two closures of one lambda captured two positions", () => {
    const a = program(
      "const slots: P[] = [{ n: 1 }, { n: 2 }];",
      "const setter = (i: i32): ((p: P) => void) => (p) => { slots[i] = p; };",
      "export function main(): i32 { const s0 = setter(0), s1 = setter(1); const p: P = { n: 3 }; s0(p); s1({ n: 5 });",
      "p.n = 9;",
      "return slots[0]!.n; }",
    );
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 4: p.n = 9/)]);
  });
});

describe("what a condition says about a position", () => {
  // `at` takes a position from either end, so that there is an element says nothing about the sign.
  const removal = (test: string, at = "i"): readonly string[] => program("export function main(xs: P[], i: i32): i32 {", `if (${test}) return 0; const b = xs.at(${at})!; xs.splice(${at}, 1);`, "b.n = 9; return xs.length; }").errors;

  test("a position that is not negative is removed by a splice", () => {
    for (const test of ["i < 0", "!(i >= 0)", "0 > i", "i <= -1", "i < 1", "i !== 3", "i < 0 || i >= xs.length"]) expect([test, removal(test)]).toEqual([test, []]);
  });

  test("a position that can be negative names an element that stays", () => {
    for (const test of ["i > 0", "i < -1", "i === 0", "i + 1 <= 0", "i >= xs.length"]) expect([test, removal(test).length]).toEqual([test, 1]);
  });

  test("the result of a search is -1 or a position", () => {
    const found = (test: string): readonly string[] => program("export function main(xs: P[]): i32 {", "const i = xs.findIndex((x) => x.n === 1);", `if (${test}) return 0; const b = xs.at(i)!; xs.splice(i, 1);`, "b.n = 9; return xs.length; }").errors;
    expect([found("i === -1"), found("i < 0"), found("i == -1 || xs.length > 9")]).toEqual([[], [], []]);
    expect(found("i === 0")).toHaveLength(1);
  });

  test("an assignment after the test ends what it said", () => {
    expect(program("export function main(xs: P[], n: i32): i32 {", "let i = n; if (i < 0) return 0; i = i - 1; const b = xs.at(i)!; xs.splice(i, 1);", "b.n = 9; return xs.length; }").errors).toHaveLength(1);
  });

  test("a position with an element is not negative", () => {
    const removed = (...body: readonly string[]): readonly string[] => program("export function main(xs: P[], n: i32): i32 {", "let i = n;", ...body, "return xs.length; }").errors;
    expect(removed("const b = xs[i]!; xs.splice(i, 1); b.n = 9;")).toEqual([]);
    expect(removed("const b = xs[i + 1]!; xs.splice(i + 1, 1); b.n = 9;")).toEqual([]);
    expect(removed("const b = xs[i]; if (b === undefined) return 0; xs.splice(i, 1); b.n = 9;")).toEqual([]);
    // `i + 1` is not below 0, and `i` can be -1.
    expect(removed("const b = xs[i + 1]!; const c = xs.at(i)!; xs.splice(i, 1); c.n = b.n;")).toHaveLength(1);
    expect(removed("const b = xs[i]!; i = i - 1; const c = xs.at(i)!; xs.splice(i, 1); c.n = b.n;")).toHaveLength(1);
    expect(removed("const b = xs[i]; i = i - 1; if (b === undefined) return 0; const c = xs.at(i)!; xs.splice(i, 1); c.n = b.n;")).toHaveLength(1);
  });

  test("the position of a result has what the callee and the argument say of it", () => {
    const a = program("function get(list: P[], i: i32): P { return list[i]!; }", "export function main(xs: P[]): void { const held = get(xs, 0); xs[1] = { n: 4 }; held.n = 5; }");
    expect(a.errors).toEqual([]);
  });

  test("a counter keeps its distance from the one it started from", () => {
    const hit = "function hit(a: P, b: P): void { a.n += b.n; }";
    const pairs = (start: string, step = "j++"): readonly string[] => program(hit, `export function main(xs: P[]): void { for (let i: i32 = 0; i < xs.length; i++) for (let j: i32 = ${start}; j < xs.length; ${step})`, "hit(xs[i]!, xs[j]!); }").errors;
    expect([pairs("i + 1"), pairs("i + 2", "j += 3")]).toEqual([[], []]);
    expect([pairs("i").length, pairs("0").length, pairs("i + 1", "j--").length]).toEqual([1, 1, 1]);
  });
});

describe("the analysis ends", () => {
  const reg = "const reg: P[] = []; const other: P[] = [];";

  test.each([
    ["one object in two arrays", `${reg} export function main(): void { const p: P = { n: 1 }; reg.push(p); other.push(p); }`],
    ["one object twice in an array", `${reg} export function main(): void { const p: P = { n: 1 }; reg.push(p); reg.push(p); }`],
    ["at the front", `${reg} export function main(): void { const p: P = { n: 1 }; reg.unshift(p); other.push(p); }`],
    ["a copy between two arrays", `${reg} export function main(): void { reg[reg.length] = other[other.length - 1]!; }`],
    ["both ways", `${reg} export function main(): void { reg[reg.length] = other[other.length - 1]!; } export function back(): void { other.unshift(reg[0]!); }`],
  ])("%s, with every call of the host", (_, source) => {
    expect(program(source).errors).toEqual([]);
  }, 2_000);

  test("a pair that a call of the host leaves is there at the next one", () => {
    const a = program(reg, "export function add(): void { const p: P = { n: 1 }; reg.push(p); other.push(p); }", "export function bump(): void {", "reg[0]!.n += 1; }", "export function read(): i32 { return other[0]!.n; }");
    expect(a.errors).toEqual([expect.stringMatching(/^MT7030 4: reg\[0\]!.n \+= 1/)]);
  }, 2_000);

  test("two module-level objects change places between two calls of the host", () => {
    const a = program("let a: P = { n: 1 }; let b: P = { n: 2 };", "export function flip(): void { const t = a; a = b; b = t; }", "export function main(): i32 { a.n = 7; return b.n; }");
    expect(a.errors).toEqual([]);
  });

  test("a loop over an array that left its field writes the elements", () => {
    const a = program("export function step(o: { items: P[] }): void { const old = o.items; o.items = []; for (const x of old) { x.n++; o.items.push(x); } }");
    expect(a.errors).toEqual([]);
    expect(a.isTaken("o.items")).toBe(true);
  });
});

test("the analysis ends where a loop runs between the read of an element and its test", () => {
  const a = program("const xs: P[] = []; export function main(): i32 { const b = xs[1]; let s: i32 = 0; for (let i: i32 = 0; i < xs.length; i++) s += xs[i]!.n;", "return b === undefined ? s : b.n; }");
  expect(a.errors).toEqual([]);
}, 2_000);

test("the analysis ends for objects of a recursive type that change places", () => {
  // A path that passes one type more often than the limit stands for everything below it, and
  // the two places are one for the analysis.
  const a = program(
    "interface N { n: i32; kids: N[]; p: P } const g: N = { n: 1, kids: [{ n: 3, kids: [], p: { n: 3 } }], p: { n: 5 } };",
    "export function main(): void { g.kids.forEach((e) => { const t: P = e.kids[0]!.p; e.kids[0]!.p = e.p;",
    "e.p = t; }); }",
  );
  expect(a.errors.every((text) => text.startsWith("MT7030"))).toBe(true);
}, 2_000);

test("the analysis ends where the elements of a tuple change places with those of an array in it", () => {
  // The two elements of the tuple have different types, and no path leads from one into the other.
  const a = program(
    "let g: [P, P[]] = [{ n: 1 }, [{ n: 2 }, { n: 3 }]];",
    "export function main(): void { g[1].forEach((e) => { g[1].push(e); });",
    "const t: P = g[1][0]!; g[1][0] = g[0]; g[0] = t; g[1].pop(); }",
  );
  expect(a.errors.every((text) => text.startsWith("MT7030"))).toBe(true);
  // A name of one element says nothing about the other one.
  expect(errors(three, "const q: [P, P] = [{ n: 1 }, { n: 2 }];", "keep.v = q[0];", "q[1].n = 5;")).toEqual([]);
  expect(errors(three, "const q: [P, P] = [{ n: 1 }, { n: 2 }];", "keep.v = q[0];", "q[0].n = 5;")).toHaveLength(1);
}, 2_000);

test("the analysis ends where an object and a part of it with another type change places with one object", () => {
  // What follows from a pair with a deep path names fields that the other object does not have.
  const a = program(
    "interface N { n: i32; kids: N[]; p: P } const g: N = { n: 1, kids: [{ n: 3, kids: [], p: { n: 3 } }], p: { n: 5 } };",
    "export function main(i: i32): void { g.kids[i] = g.kids[0]!; g.kids.push(g); g.kids[0]!.p = g.p; g.p = g.kids[i]!.p; }",
  );
  expect(a.errors.every((text) => text.startsWith("MT7030"))).toBe(true);
}, 2_000);

describe("an index expression that assigns its variable names the position it had as a value", () => {
  // The object of the position is read under one name and written under the other one.
  const same = ["const a = xs[AT]!; const j = WRITTEN; a.n = 5; return xs[j]!.n;"];
  const run = (start: number, at: string, written: string, first = "const a"): readonly string[] =>
    program("export function main(): i32 {", three, `let i: i32 = ${start};`, ...same.map((line) => line.replace("const a", first).replace("AT", at).replace("WRITTEN", written)), "}").errors;

  test.each([
    ["i++", 0, "i"],
    ["++i", 0, "i - 1"],
    ["i--", 2, "i"],
    ["--i", 2, "i + 1"],
    ["i += 2", 0, "i - 1"],
    ["i -= 2", 2, "i + 1"],
    ["i = 1", 0, "0"],
  ])("`xs[%s]` is not another element", (at, start, other) => {
    expect(run(start, at, other)).toEqual([]);
  });

  test.each([
    ["i++", 0, "i - 1"],
    ["++i", 0, "i"],
    ["i--", 2, "i + 1"],
    ["--i", 2, "i"],
    ["i += 2", 0, "i"],
    ["i -= 2", 2, "i"],
  ])("`xs[%s]` is this element", (at, start, written) => {
    const errors = program("export function main(): i32 {", three, `let i: i32 = ${start};`, `keep.v = xs[${at}]!; xs[${written}]!.n = 5; return keep.v.n; }`).errors;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith("MT7030");
  });

  test("an element that moves to the slot behind it", () => {
    expect(errors(three, "let i: i32 = 0; const v = xs[i++]!; xs[i++] = { n: 9 }; v.n = 1;")).toEqual([]);
    expect(errors(three, "let to: i32 = 0; for (let from: i32 = 1; from < xs.length; from++) { const v = xs[from]!; xs[from] = { n: 0 }; xs[to++] = v; }")).toEqual([]);
  });

  test("the operand on the left has the value from before the assignment on the right", () => {
    expect(errors(three, "let i: i32 = 1; keep.v = xs[i - (i = 1)]!; xs[0]!.n = 5;")).toHaveLength(1);
    expect(errors(three, "let i: i32 = 0; keep.v = xs[i + (i++, 2)]!; xs[2]!.n = 5;")).toHaveLength(1);
  });

  test("a number in a slot", () => {
    const queue = (take: string, back: string): readonly string[] =>
      program("class Queue { xs: P[] = [{ n: 1 }, { n: 2 }, { n: 3 }]; head: i32 = 0;", `main(): i32 { keep.v = this.xs[${take}]!; this.xs[${back}] = { n: 7 }; keep.v.n = 5; return this.xs[0]!.n; } }`, "export function main(): i32 { return new Queue().main(); }").errors;
    expect(queue("this.head++", "this.head - 1")).toEqual([]);
    expect(queue("++this.head", "this.head")).toEqual([]);
    expect(queue("this.head++", "this.head")).toHaveLength(1);
    expect(queue("++this.head", "this.head - 1")).toHaveLength(1);
  });
});
