// Programs in which calls of recursive functions leave objects with hundreds of names. Nearly all pairs
// that follow from the names before and after a call are found many times.

import { expect, test } from "bun:test";
import { jobOf } from "../../../microts/compiler/testing/fuzz/job.ts";
import { Judge } from "../../../microts/compiler/testing/fuzz/judge.ts";
import { profileNamed } from "../../../microts/compiler/testing/fuzz/profiles.ts";
import { randomProgram } from "../../../microts/compiler/testing/fuzz/program.ts";
import { isDefect } from "../../../microts/compiler/testing/fuzz/report.ts";
import { analyse } from "./alias-kit.ts";

test("the analysis of an object with many names ends in time", async () => {
  using judge = new Judge({ stage: "built", timeoutMs: 12_000 });
  const programs = [[741022, "arrays"], [801146, "calls"]] as const;
  const verdicts = await judge.all(programs.map(([seed, profile]) => jobOf(randomProgram(seed, profileNamed(profile)))));
  expect(verdicts.filter(isDefect)).toEqual([]);
}, 40_000);

test("one object that moves through many arrays", () => {
  const arrays = Array.from({ length: 40 }, (_, i) => `const g${i}: P[] = [{ n: ${i} }];`);
  const moves = arrays.map((_, i) => `g${(i + 1) % arrays.length}.push(g${i}[0]!);`);
  expect(analyse(["interface P { n: i32 }", ...arrays, "export function main(): i32 {", ...moves, "return g0.length; }"].join("\n")).errors).toEqual([]);
}, 5_000);

test("a walk over types that contain each other", () => {
  // Each type has a list of the next one and one value of the type after that, so the number
  // of ways from a type back to itself doubles with each type.
  const count = 8;
  const types = Array.from({ length: count }, (_, i) => `interface T${i} { n: i32; list: T${(i + 1) % count}[]; one: T${(i + 2) % count} | null }`);
  const walks = types.map((_, i) => `function walk${i}(t: T${i}): i32 { let s = t.n; for (const c of t.list) s += walk${(i + 1) % count}(c); if (t.one !== null) s += walk${(i + 2) % count}(t.one); return s; }`);
  expect(analyse([...types, ...walks, "export function main(): i32 { return walk0({ n: 1, list: [], one: null }); }"].join("\n")).errors).toEqual([]);
}, 5_000);

test("a walk over types each of which has a list of every other one", () => {
  const all = Array.from({ length: 12 }, (_, i) => i);
  const types = all.map((i) => `interface T${i} { n: i32; ${all.map((j) => `k${j}: T${j}[]`).join("; ")} }`);
  const walks = all.map((i) => `function walk${i}(t: T${i}): i32 { let s = t.n; ${all.map((j) => `for (const c of t.k${j}) s += walk${j}(c);`).join(" ")} return s; }`);
  const main = `export function main(): i32 { return walk0({ n: 1, ${all.map((j) => `k${j}: []`).join(", ")} }); }`;
  expect(analyse([...types, ...walks, main].join("\n")).errors).toEqual([]);
}, 5_000);

test("functions over a tree with many kinds of nodes", () => {
  const all = Array.from({ length: 16 }, (_, i) => i);
  const type = `type E = { kind: "leaf"; n: i32 } | ${all.map((i) => `{ kind: "k${i}"; l${i}: E; r${i}: E; n${i}: i32 }`).join(" | ")};`;
  const cases = (leaf: string, node: (i: number) => string): string => `switch (e.kind) { case "leaf": ${leaf} ${all.map((i) => `case "k${i}": ${node(i)}`).join(" ")} }`;
  const functions = [
    `function sum(e: E): i32 { ${cases("return e.n;", (i) => `return sum(e.l${i}) + sum(e.r${i}) + e.n${i};`)} }`,
    `function raise(e: E): void { ${cases("e.n++; break;", (i) => `raise(e.l${i}); raise(e.r${i}); e.n${i}++; break;`)} }`,
    // The new tree has the leaves of the old one.
    `function mirror(e: E): E { ${cases("return e;", (i) => `return { kind: "k${i}", l${i}: mirror(e.r${i}), r${i}: mirror(e.l${i}), n${i}: e.n${i} };`)} }`,
  ];
  const tree = 'const e: E = { kind: "k0", l0: { kind: "leaf", n: 1 }, r0: { kind: "leaf", n: 2 }, n0: 3 };';
  const program = (uses: string): string => [type, ...functions, `export function main(): i32 { ${tree} ${uses} }`].join("\n");
  expect(analyse(program("raise(e); return sum(mirror(e)) + sum(e);")).errors).toEqual([]);
  // The leaves have two names, whatever is known of the nodes around them.
  const shared = analyse(program("const m = mirror(e); raise(m); return sum(e);"));
  expect(shared.errors).toHaveLength(1);
  expect(shared.errors[0]).toStartWith("MT7030");
}, 10_000);

test("a chain of calls that each write one object of the module and read others", () => {
  const block = (i: number): string => `interface Row${i} { id: i32; n: i32; on: boolean }
    class Store${i} {
      rows: Row${i}[] = [];
      last: i32 = -1;
      add(n: i32): void { this.rows.push({ id: this.rows.length, n, on: false }); }
      toggle(at: i32): void { const row = this.rows[at]!; row.on = !row.on; this.last = at; }
      swap(a: i32, b: i32): void { const row = this.rows[a]!; this.rows[a] = this.rows[b]!; this.rows[b] = row; }
      prune(): void { this.rows = this.rows.filter((row) => row.on); }
      sum(): i32 { let s: i32 = 0; for (const row of this.rows) if (row.on) s += row.n; return s; }
    }
    const store${i} = new Store${i}();
    function step${i}(n: i32): i32 { for (let k: i32 = 0; k < 4; k++) store${i}.add(n + k); store${i}.toggle(1); store${i}.swap(0, 2); const s = store${i}.sum(); store${i}.prune(); return s${i === 0 ? "" : ` + step${i - 1}(n + 1)`}; }`;
  const count = 40;
  const source = [...Array.from({ length: count }, (_, i) => block(i)), `export function main(): i32 { return step${count - 1}(1); }`].join("\n");
  expect(analyse(source).errors).toEqual([]);
}, 5_000);

test("loops that follow each other, each of which shares objects with the next one", () => {
  const count = 40;
  const all = Array.from({ length: count }, (_, i) => i);
  const arrays = all.map((i) => `const g${i}: P[] = [{ n: ${i} }];`);
  const loops = all.map((i) => `for (const p of g${i}) if (g${(i + 1) % count}.length < 3) g${(i + 1) % count}.push(p);`);
  expect(analyse(["interface P { n: i32 }", ...arrays, "export function main(): i32 { for (let k: i32 = 0; k < 2; k++) {", ...loops, "} return g0.length; }"].join("\n")).errors).toEqual([]);
}, 5_000);

/** `count` arrays, each of which gets an object of the next one. `name` names an array, `wrap` makes the code that moves one object a function. */
function ring(count: number, name: (i: number) => string, wrap = (i: number, move: string): string => `function move${i}(): void { ${move} }`): readonly string[] {
  return Array.from({ length: count }, (_, i) => wrap(i, `${name(i)}.push(${name((i + 1) % count)}[0]!);`));
}

const numbers = (count: number): readonly number[] => Array.from({ length: count }, (_, i) => i);
const arrays = (count: number): readonly string[] => numbers(count).map((i) => `const g${i}: P[] = [{ n: ${i} }];`);
const moveAll = (count: number): string => numbers(count).map((i) => `move${i}();`).join(" ");
const errorsOf = (...lines: readonly string[]): readonly string[] => analyse(["interface P { n: i32 }", ...lines].join("\n")).errors;

test("an object reaches the last of many arrays after as many calls of the host", () => {
  const count = 100;
  expect(errorsOf(...arrays(count), ...ring(count, (i) => `g${i}`), `export function main(): i32 { ${moveAll(count)} return g0[0]!.n; }`)).toEqual([]);
}, 5_000);

test("the same with arrays in the fields of one object", () => {
  const count = 80;
  const state = `const s: { ${numbers(count).map((i) => `g${i}: P[]`).join("; ")} } = { ${numbers(count).map((i) => `g${i}: [{ n: ${i} }]`).join(", ")} };`;
  expect(errorsOf(state, ...ring(count, (i) => `s.g${i}`), `export function main(): i32 { ${moveAll(count)} return s.g0[0]!.n; }`)).toEqual([]);
}, 5_000);

test("the same with functions that the host calls in any order", () => {
  const count = 80;
  const exported = ring(count, (i) => `g${i}`, (i, move) => `export function move${i}(): void { ${move} }`);
  expect(errorsOf(...arrays(count), ...exported, "export function main(): i32 { return g0[0]!.n; }")).toEqual([]);
}, 5_000);

test("the same in one loop over local arrays", () => {
  const count = 80;
  const moves = ring(count, (i) => `g${i}`, (_, move) => move);
  expect(errorsOf("export function main(k: i32): i32 {", ...arrays(count), "for (let r: i32 = 0; r < k; r++) {", ...moves, "} return g0[0]!.n; }")).toEqual([]);
}, 5_000);

test("the same with functions that call each other", () => {
  const count = 15;
  const calls = ring(count, (i) => `g${i}`, (i, move) => `function move${i}(d: i32): void { if (d > 0) { ${move} move${(i + 1) % count}(d - 1); } }`);
  expect(errorsOf(...arrays(count), ...calls, "export function main(): i32 { move0(3); return g0[0]!.n; }")).toEqual([]);
}, 5_000);

test("a write shows through the name that is furthest away, in each of these forms", () => {
  const count = 24;
  const last = count - 1;
  const variables = arrays(count).map((line) => line.replace("const", "let"));
  // An object of the last array gets to the first one only after as many rounds as there are arrays.
  const line = (wrap?: (i: number, move: string) => string): readonly string[] => ring(count, (i) => `g${i}`, wrap).slice(0, last);
  // The arrays from `from` on are empty when the object is written: no other name of it is left.
  const writeAfter = (from: number): string => `${numbers(last).slice(from).map((i) => `g${i} = [];`).join(" ")} g${last}[0]!.n++;`;
  const forms = [
    (from: number) => [...variables, ...line(), `export function run(): void { ${moveAll(last)} }`, `export function write(): void { ${writeAfter(from)} }`, "export function main(): i32 { return g0.length > 0 ? g0[0]!.n : 0; }"],
    (from: number) => [...variables, ...line((i, move) => `export function move${i}(): void { ${move} }`), `export function write(): void { ${writeAfter(from)} }`, "export function main(): i32 { return g0.length > 0 ? g0[0]!.n : 0; }"],
    (from: number) => ["export function main(k: i32): i32 {", ...variables, "for (let r: i32 = 0; r < k; r++) {", ...line((_, move) => move), "}", writeAfter(from), "return g0.length > 0 ? g0[0]!.n : 0; }"],
  ];
  for (const form of forms) {
    const errors = errorsOf(...form(1));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^MT7030 .*g23\[0\]!\.n\+\+/);
    expect(errorsOf(...form(0))).toEqual([]);
  }
}, 10_000);

test("an object that is a part of another one twice, at each of many levels", () => {
  const levels = numbers(13);
  const main = (calls: string): string => `export function main(): i32 { ${calls} }`;
  const generic = "interface Two<A> { a: A; b: A } function two<T>(x: T): Two<T> { return { a: x, b: x }; }";
  expect(errorsOf(generic, main(`const v = ${"two(".repeat(levels.length)}1${")".repeat(levels.length)}; return v.a === undefined ? 0 : 1;`))).toEqual([]);

  const types = ["interface T0 { n: i32 }", ...levels.map((i) => `interface T${i + 1} { a: T${i}; b: T${i} }`)];
  const build = ["const v0: T0 = { n: 1 };", ...levels.map((i) => `const v${i + 1}: T${i + 1} = { a: v${i}, b: v${i} };`)].join(" ");
  const at = (name: "a" | "b"): string => `v${levels.length}${`.${name}`.repeat(levels.length)}.n`;
  expect(errorsOf(...types, main(`${build} return ${at("a")} + ${at("b")};`))).toEqual([]);
  const written = errorsOf(...types, main(`${build} ${at("a")} = 2; return ${at("b")};`));
  expect(written).toHaveLength(1);
  expect(written[0]).toStartWith("MT7030");
}, 10_000);
