// Flow narrowings and the writes that end them. A line that ends with `// ends` has a use at a
// narrowed type that is rejected; no other line has one.

import { describe, expect, test } from "bun:test";
import { analyse } from "./alias-kit.ts";

const TYPES = `type S = { kind: "circle"; r: i32 } | { kind: "square"; side: i32 } | { kind: "dot" }; interface O { s?: S; t: S; n?: i32; c: i32; p?: { s: S; q?: i32 }; e: "a" | "b" | "c" } `;

function check(...lines: readonly string[]): void {
  const errors = analyse(TYPES + lines.join("\n")).errors;
  const found = errors.map((error) => (/^MT7033 (\d+):/.exec(error)?.[1] ?? error));
  expect([...new Set(found)].sort()).toEqual(lines.flatMap((line, i) => (line.endsWith("// ends") ? [String(i + 1)] : [])).sort());
}

/** Each text is the body of a function of its own over `o: O`, with these functions to call. */
function bodies(...texts: readonly string[]): void {
  const helpers = [
    `function wipe(o: O): void { o.s = undefined; o.n = undefined; o.e = "a"; }`,
    `function dot(o: O): void { o.t = { kind: "dot" }; }`,
    `function cut(o: O): void { o.p = undefined; }`,
    `function count(o: O): void { o.c++; }`,
    `function grow(o: O): void { if (o.t.kind === "circle") o.t.r++; }`,
    `function isCircle(s: S): s is { kind: "circle"; r: i32 } { return s.kind === "circle"; }`,
    `function twice(f: () => void): void { f(); f(); }`,
  ];
  check(
    ...helpers,
    ...texts.map((text, i) => {
      const [code, mark] = text.split(" // ");
      return `export function f${i}(o: O, other: O, ns: i32[], k: i32): i32 { ${code} return 0; }${mark === undefined ? "" : ` // ${mark}`}`;
    }),
  );
}

describe("fields", () => {
  test("a call ends the narrowing when it assigns the field or an object around it", () => {
    bodies(
      `if (o.t.kind === "circle") { dot(o); return o.t.r; } // ends`,
      `if (o.p !== undefined && o.p.q !== undefined) { cut(o); return o.p.q; } // ends`,
      `if (o.p?.s.kind === "circle") { cut(o); return o.p.s.r; } // ends`,
      `if (o.t.kind === "circle") { count(o); return o.t.r; }`,
      `if (o.t.kind === "circle") { grow(o); return o.t.r; }`,
      `if (o.p?.s.kind === "circle") { dot(o); return o.p.s.r; }`,
      `if (o.t.kind === "circle") { dot(other); return o.t.r; }`,
    );
  });

  test("so does an assignment through another name", () => {
    bodies(`if (o.n !== undefined) { const p = o; p.n = undefined; return o.n; } // ends`, `const p = o.p; if (p !== undefined && p.q !== undefined && o.p !== undefined) { o.p.q = undefined; return p.q; } // ends`);
  });

  test("a test after the call narrows again", () => {
    bodies(
      `if (o.t.kind === "circle") { dot(o); if (o.t.kind === "circle") return o.t.r; }`,
      `if (o.n !== undefined) { wipe(o); if (o.n !== undefined) return o.n; }`,
      `if (o.n !== undefined) { wipe(o); return o.n ?? 5; }`,
      `if (o.s) { wipe(o); if (o.s) return o.s.kind === "dot" ? 1 : 2; }`,
      `if (isCircle(o.t)) { dot(o); if (isCircle(o.t)) return o.t.r; }`,
      `if (isCircle(o.t)) { dot(o); return o.t.r; } // ends`,
      `if (o.p?.s.kind === "circle") { cut(o); if (o.p !== undefined && o.p.s.kind === "circle") return o.p.s.r; }`,
      `if (o.t.kind !== "dot") { dot(o); if (o.t.kind !== "circle" && o.t.kind !== "square") return 1; return o.t.kind === "circle" ? o.t.r : o.t.side; }`,
      `if (o.t.kind !== "dot") { dot(o); return o.t.kind === "circle" ? o.t.r : o.t.side; } // ends`,
      `if (o.e === "b" || o.e === "c") { wipe(o); const e: "b" | "c" = o.e; return e === "b" ? 1 : 2; } // ends`,
    );
  });

  test("an assignment that the checker sees starts anew", () => {
    bodies(
      `if (o.t.kind === "circle") { dot(o); o.t = { kind: "circle", r: 1 }; return o.t.r; }`,
      `o.s ??= { kind: "dot" }; count(o); return o.s.kind === "dot" ? 1 : 2;`,
      `o.s ??= { kind: "dot" }; wipe(o); return o.s.kind === "dot" ? 1 : 2; // ends`,
    );
  });

  test("a switch tests its operand", () => {
    bodies(
      `switch (o.t.kind) { case "circle": count(o); return o.t.r; case "square": return o.t.side; default: return 1; }`,
      `switch (o.t.kind) { case "circle": dot(o); return o.t.r; case "square": return o.t.side; default: return 1; } // ends`,
      `if (o.t.kind === "dot") return 1; dot(o); switch (o.t.kind) { case "circle": return o.t.r; case "square": return o.t.side; }`,
    );
  });
});

test("the absent values of a place are two", () => {
  check(
    "interface N { n: i32 | null; b?: i32 | null; c: i32; } function nul(o: N): void { o.n = null; o.b = null; } function und(o: N): void { o.b = undefined; }",
    `export function a(o: N): i32 { if (o.n !== null) { nul(o); return o.n; } return 0; } // ends`,
    `export function b(o: N): i32 { if (o.n !== null) { nul(o); if (o.n !== null) return o.n; } return 0; }`,
    `export function c(o: N): i32 { if (o.b != null) { nul(o); return o.b; } return 0; } // ends`,
    `export function d(o: N): i32 { if (o.b != null) { und(o); if (o.b != null) return o.b; } return 0; }`,
    `export function e(o: N): i32 { if (o.b !== undefined) { und(o); if (o.b !== null) return o.b; } return 0; } // ends`,
    `export function f(o: N): i32 { if (o.b != null) { und(o); if (o.b !== null && o.b !== undefined) return o.b; } return 0; }`,
    `export function g(o: N): i32 { o.b ??= 4; und(o); return o.b; } // ends`,
    `export function h(o: N): i32 { o.b ??= 4; return o.b; }`,
    `export function i(o: N): i32 { if (o.b != null) { nul(o); return o.b ?? 3; } return 0; }`,
    `export function j(o: N): i32 { if (o.b !== null) { nul(o); const t: i32 | undefined = o.b; return t ?? 1; } return 0; } // ends`,
  );
});

describe("variables", () => {
  test("a variable that nothing assigns keeps its value", () => {
    bodies(`const t = o.t; if (t.kind === "circle") { o.t = { kind: "dot" }; return t.r; }`, `const n = o.n; if (n === undefined) return 0; const g = (): i32 => { wipe(o); return n; }; return g() + g() + n;`);
  });

  test("a variable gets what the checker believes of the value", () => {
    bodies(
      `if (o.t.kind === "circle") { const t: S = o.t; dot(o); return t.r; }`,
      `if (o.t.kind === "circle") { dot(o); const t: S = o.t; return t.r; } // ends`,
      `if (o.t.kind === "circle") { dot(o); const t: S = o.t; const g = (): i32 => t.r; return g(); } // ends`,
      `if (o.t.kind === "circle") { dot(o); const t: S = k > 1 ? o.t : { kind: "circle", r: 1 }; return t.r; } // ends`,
    );
  });

  test("a captured variable is assigned by the calls of the function that captured it", () => {
    bodies(
      `let n: i32 | undefined = 1; const clear = (): void => { n = undefined; }; n = 2; clear(); return n; // ends`,
      `let n: i32 | undefined = 1; const clear = (): void => { n = undefined; }; n = 2; twice(clear); return n; // ends`,
      `let n: i32 | undefined = 1; const clear = (): void => { n = undefined; }; clear(); n = 2; return n;`,
      `let n: i32 | undefined = k; ns.forEach((m) => { if (m > 1) n = undefined; }); return n; // ends`,
      `let n: i32 | undefined = undefined; ns.forEach((m) => { if (n === undefined || m > n) n = m; });`,
    );
  });

  test("a function that one parameter stands for can be any of those the program passes", () => {
    check(
      `function run(f: () => void): void { f(); }`,
      `function pass(f: () => void): void { let n: i32 = 1; const g = (): i32 => { f(); return n; }; n = g(); }`,
      `export function a(o: O): i32 { if (o.n !== undefined) { run(() => { o.n = undefined; }); return o.n; } return 0; } // ends`,
      `export function b(): i32 { let t: i32 | undefined = 1; const clear = (): void => { t = undefined; }; t = 2; pass(clear); return t; } // ends`,
    );
  });

  test("module-level variables", () => {
    check(
      `let mode: S = { kind: "dot" }; let ticks: i32 = 0;`,
      `function reset(): void { mode = { kind: "dot" }; }`,
      `function tick(): void { ticks++; }`,
      `export function a(): i32 { if (mode.kind === "circle") { tick(); return mode.r; } return 0; }`,
      `export function b(): i32 { if (mode.kind === "circle") { reset(); return mode.r; } return 0; } // ends`,
    );
  });
});

describe("loops and callbacks", () => {
  test("a write in a later part of a loop reaches the next iteration", () => {
    bodies(
      `if (o.t.kind === "circle") { for (const n of ns) { if (n > o.t.r) return n; dot(o); } } // ends`,
      `if (o.t.kind === "circle") { for (const n of ns) { if (n > 2) dot(o); else return o.t.r; } } // ends`,
      `if (o.t.kind === "circle") { for (const n of ns) { if (n > 2) { dot(o); break; } return o.t.r; } }`,
      `let sum: i32 = 0; while (o.t.kind === "circle") { sum += o.t.r; dot(o); } return sum;`,
    );
  });

  test("a callback starts with the declared types", () => {
    bodies(
      `let sum: i32 = 0; if (o.n !== undefined) { ns.forEach((n) => { if (o.n !== undefined) sum += o.n + n; }); return sum + o.n; }`,
      `if (o.n !== undefined) { ns.forEach((n) => { if (n > 1) wipe(o); }); return o.n; } // ends`,
      `let at: O["p"] = o.p; while (at !== undefined) { const n = at.q; at = n === undefined ? undefined : { s: { kind: "dot" } }; }`,
    );
  });
});

describe("elements", () => {
  const list = (body: string, mark = ""): string => `export function g${body.length}(xs: (i32 | undefined)[], ss: S[], i: i32, j: i32): i32 { ${body} return 0; }${mark}`;

  test("appending keeps a present element, removing and moving end it", () => {
    check(
      list(`if (ss[0]?.kind === "circle") { ss.push({ kind: "dot" }); return ss[0].r; }`),
      list(`if (ss[0]?.kind === "circle") { ss.splice(1, 1); return ss[0].r; }`, " // ends"),
      list(`if (ss[i]?.kind === "circle") { ss.sort((a, b) => (a.kind === b.kind ? 0 : 1)); return ss[i].r; }`, " // ends"),
      list(`if (ss[i]?.kind === "circle") { ss.pop(); return ss[i].r; }`, " // ends"),
      list(`if (ss[i]?.kind === "circle") { ss.length = 0; return ss[i].r; }`, " // ends"),
    );
  });

  test("an assignment to another element ends it when the positions can be equal", () => {
    check(
      list(`if (xs[i] !== undefined) { xs[i + 1] = undefined; return xs[i]; }`),
      list(`if (xs[i] !== undefined) { xs[j] = undefined; return xs[i]; }`, " // ends"),
      list(`if (xs[1] !== undefined) { xs[2] = undefined; xs[0] = undefined; return xs[1]; }`),
    );
  });
});

test("an accessor property changes with what its getter reads", () => {
  check(
    `class Box { private own?: S = { kind: "dot" }; list: S[] = []; at: i32 = 0; hits: i32 = 0;`,
    `get cur(): S | undefined { return this.own; }`,
    `get pick(): S | undefined { return this.list[this.at]; }`,
    `get made(): S | undefined { return this.hits > 3 ? { kind: "circle", r: this.hits } : undefined; }`,
    `get counted(): i32 | undefined { this.hits++; return this.hits > 3 ? this.hits : undefined; }`,
    `get drawn(): i32 | undefined { const n = Math.random(); return n > 0.5 ? 1 : undefined; }`,
    `hit(): void { this.hits++; } clear(): void { this.own = undefined; } next(): void { this.at++; }`,
    `a(): i32 { if (this.cur !== undefined) { this.hit(); return this.cur.kind === "dot" ? 1 : 2; } return 0; }`,
    `b(): i32 { if (this.cur !== undefined) { this.clear(); return this.cur.kind === "dot" ? 1 : 2; } return 0; } // ends`,
    `c(): i32 { if (this.pick !== undefined) { this.hit(); return this.pick.kind === "dot" ? 1 : 2; } return 0; }`,
    `d(): i32 { if (this.pick !== undefined) { this.next(); return this.pick.kind === "dot" ? 1 : 2; } return 0; } // ends`,
    `e(): i32 { if (this.made !== undefined) { this.next(); return this.made.kind === "dot" ? 1 : 2; } return 0; }`,
    `f(): i32 { if (this.made !== undefined) { this.hit(); return this.made.kind === "dot" ? 1 : 2; } return 0; } // ends`,
    `g(): i32 { if (this.counted !== undefined) return this.counted + 1; return 0; } // ends`,
    `h(): i32 { if (this.drawn !== undefined) return this.drawn + 1; return 0; } // ends`,
    `}`,
    `export function main(): i32 { const b = new Box(); return b.a() + b.b() + b.c() + b.d() + b.e() + b.f() + b.g() + b.h(); }`,
  );
});

test("the report names the place, the call and the write in the callee", () => {
  const { aliases } = analyse(`class A { n?: i32 = 1; clear(): void { this.n = undefined; } get(): i32 { if (this.n === undefined) return 0; this.clear(); return this.n + this.n; } } export function main(): i32 { return new A().get(); }`);
  expect(aliases.diagnostics.map(({ message, labels, help }) => [message, ...labels.map((label) => label.message), help])).toEqual([
    [
      "the narrowing of `this.n` does not hold here: the call of `A.clear` after the test can assign it",
      "this call can assign it",
      "the callee writes here",
      "test `this.n` again after that, or bind it to a `const` before the test and use the `const`",
    ],
  ]);
});
