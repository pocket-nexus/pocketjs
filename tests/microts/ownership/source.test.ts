// The ownership pass on source programs: each gives the values of JavaScript in the
// interpreter before and after the pass, and a sample in native code. The named programs are
// the smallest ones of defects that random programs found.

import { describe, expect, test } from "bun:test";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { type Job, jobOfSource } from "../../../microts/compiler/testing/fuzz/job.ts";
import { judgeNative } from "../../../microts/compiler/testing/fuzz/native-batch.ts";
import { judge, type Verdict } from "../../../microts/compiler/testing/fuzz/oracle.ts";
import { cargoPath } from "../../../microts/compiler/testing/native.ts";
import { randomArgumentsSource } from "./source-arguments.ts";
import { STD } from "./source-choices.ts";
import { randomObjectSource } from "./source-objects.ts";
import { randomSlotSource } from "./source-slots.ts";
import { randomTakenSource } from "./source-taken.ts";

const OPTIONAL = `type S = { k: "c"; r: i32 } | { k: "g"; parts: i32[]; name?: string };
function make(): S { return { k: "g", name: "t", parts: [1, 2] }; }
`;
const QUAD = `interface P { n: i32 }
interface Q { p: P; ps: P[]; n: i32; ns: i32[]; t: [i32, string] }
const all: Q[] = [{ p: { n: 2 }, ps: [{ n: 1 }, { n: 5 }], n: 7, ns: [3], t: [4, "a"] }, { p: { n: 8 }, ps: [{ n: 9 }, { n: 6 }], n: 10, ns: [11], t: [12, "b"] }];
`;

const PROGRAMS: readonly (readonly [name: string, text: string])[] = [
  [
    "an optional field of a variant is taken, and another field is read",
    `${OPTIONAL}function names(s: S, out: string[]): i32 { if (s.k === "g") { out.push(s.name ?? "?"); return s.parts[0]!; } return 0; }
export function case_0(): string[] { const out: string[] = []; out.push(\`\${names(make(), out)}\`); return out; }`,
  ],
  [
    "an optional field of a variant is taken before a loop over another one",
    `${OPTIONAL}function names(s: S, out: string[]): void { if (s.k === "g") { out.push(s.name ?? "?"); for (const p of s.parts) out.push(\`\${p}\`); } }
export function case_0(): string[] { const out: string[] = []; names(make(), out); return out; }`,
  ],
  [
    "a part leaves in one case of a union inside a variant, and the other case uses the whole",
    `type U = { k: "x"; a?: string } | { k: "y"; a: string };
type V = { k: "x"; a: string } | { k: "y"; a: U };
function f(v: V, out: string[], kept: V[]): string {
  if (v.k === "y") { switch (v.a.k) { case "x": out.push(v.a.a ?? "?"); break; case "y": return v.a.a; } }
  kept.push(v);
  return "none";
}
export function case_0(): { out: string[]; kept: V[] } {
  const out: string[] = [];
  const kept: V[] = [];
  out.push(f({ k: "y", a: { k: "x", a: "p" } }, out, kept), f({ k: "y", a: { k: "y", a: "q" } }, out, kept));
  return { out, kept };
}`,
  ],
  [
    "one case writes a part of a payload, and another case reads the payload again",
    `type U = { k: "x"; a: string } | { k: "y"; a?: string };
interface R { a?: U }
function f(v: R, out: string[]): void {
  if (v.a !== undefined) { switch (v.a.k) { case "x": out.push(v.a.a); v.a.a = "new"; break; case "y": out.push(v.a.a ?? "none"); break; } }
}
export function case_0(): { out: string[]; r: R; s: R } {
  const out: string[] = [];
  const r: R = { a: { k: "x", a: "p" } };
  const s: R = { a: { k: "y", a: "q" } };
  f(r, out);
  f(s, out);
  return { out, r, s };
}`,
  ],
  [
    "one element twice, of which one part is written and another is a number",
    `${QUAD}function put(a: Q, b: Q): i32 { const k = a.ns[0]!; a.ps[0] = { n: b.n }; return k; }
export function case_0(): Q[] { all[1]!.n = put(all[0]!, all[0]!); return all; }`,
  ],
  [
    "a number comes from the element an argument for writing is taken out of",
    `${QUAD}function f(a: Q, b: [i32, string], n: i32): i32 { a.p.n += b[0] + n; return a.p.n; }
export function case_0(): Q[] { f(all[1]!, all[0]!.t, all[1]!.ns[0]!); all[0]!.n = f(all[0]!, all[1]!.t, all[0]!.ps[1]!.n); return all; }`,
  ],
  [
    "two parts of one element and one of another for writing, and the result is stored",
    `${QUAD}function f(a: P, b: P, c: [i32, string]): i32 { a.n += 1; b.n += a.n; c[0] += b.n; return c[0]; }
export function case_0(): Q[] { all[1]!.n = f(all[0]!.p, all[0]!.ps[1]!, all[1]!.t); return all; }`,
  ],
  [
    "an array is read beside one of its elements for writing",
    `${QUAD}function f(a: P, b: P[], c: Q): i32 { a.n += b[0]!.n; return c.ns[0]!; }
export function case_0(): Q[] { all[0]!.n = f(all[0]!.ps[1]!, all[0]!.ps, all[1]!); return all; }`,
  ],
  [
    "the length of an array that is given away, as a number and as the bound of a position",
    `interface P { n: i32 }
function g(x: P[]): void { x[0] = x[0]!; }
function f(x: P[]): P { g(x); return x[x.length - 1]!; }
export function case_0(): string { return \`\${f([{ n: 1 }, { n: 2 }]).n}\`; }`,
  ],
  [
    "a test that held before and does not end its path says nothing about the next one",
    `const names: string[] = ["a", "b"];
function f(c: boolean): string {
  let n = "";
  if (c) n += "1";
  const s = names[0]!;
  if (c) n += names[0]!;
  names[0] = "z";
  return s + n;
}
export function case_0(): string[] { return [f(true), f(false), ...names]; }`,
  ],
  [
    "a slot is read, the position or the array changes, and the slot at the new position gets a value",
    `const names: string[] = ["a", "b"];
const at = { head: 0 as i32 };
function next(): void { at.head = (at.head + 1) % 2; }
function shift(): void { names.shift(); names.push("n"); }
function byLocal(i: i32): string { const s = names[i]!; i = 1 - i; names[i] = ""; return s; }
function byCall(): string { const s = names[at.head]!; next(); names[at.head] = ""; return s; }
function byArray(): string { const s = names[1]!; shift(); names[1] = "q"; return s; }
function inLoop(): string { let all = ""; for (let k: i32 = 0; k < 2; k++) { const s = names[at.head]!; if (k === 1) names[at.head] = "w"; next(); all += s; } return all; }
export function case_0(): string[] { return [byLocal(0), ...names, byCall(), ...names, byArray(), ...names, inLoop(), ...names]; }`,
  ],
  [
    "a loop over an array keeps parts of its elements, and comes to them again or reads them by another name",
    `interface Row { title: string; n: i32 }
let rows: Row[] = [{ title: "a", n: 1 }, { title: "b", n: 2 }];
function twice(out: Row[]): void { for (let k: i32 = 0; k < 2; k++) for (const row of rows) { row.n += 1; out.push({ title: row.title, n: k }); } rows = []; }
function first(out: Row[]): void { for (const row of rows) { row.n += 1; out.push({ title: row.title, n: rows[0]!.title.length }, { title: rows[0]!.title, n: 9 }); } rows = []; }
function pairs(out: Row[]): void { for (const row of rows) { for (const other of rows) row.n += other.title.length; out.push({ title: row.title, n: row.n }); } rows = []; }
function last(out: Row[]): void { for (const row of rows) { row.n += 1; out.push({ title: row.title, n: row.n }); } out.push(rows[1]!); rows = []; }
export function case_0(): Row[] {
  const out: Row[] = [];
  const again = (): Row[] => [{ title: "a", n: 1 }, { title: "bc", n: 2 }];
  twice(out);
  rows = again();
  first(out);
  rows = again();
  pairs(out);
  rows = again();
  last(out);
  return out;
}`,
  ],
  [
    "a recursion that names the place of one parameter and passes another place for the next one",
    `interface P { n: i32 }
interface W { xs: P[]; g: P[][] }
const gw: { w: W } = { w: { xs: [{ n: 5 }], g: [[{ n: 31 }], [{ n: 33 }]] } };
function q(): P { return gw.w.g[1]![0]!; }
function f(x0: W, x1: P[], k: i32): void {
  if (k > 0) f(x0, gw.w.g[0]!, k - 1);
  x0.xs.push({ n: 1 });
  q().n += 1;
}
export function case_0(): i32[] { f(gw.w, [], 1); return [gw.w.g[1]![0]!.n, gw.w.xs.length]; }`,
  ],
  [
    "recursions that exchange and replace the places of their parameters",
    `interface P { n: i32 }
interface T { n: i32; kids: T[]; extra: i32[] }
const gw: { a: P[]; b: P[]; c: P[]; n: i32 } = { a: [{ n: 1 }], b: [{ n: 2 }], c: [{ n: 3 }], n: 0 };
const tree: { t: T; n: i32 } = { t: { n: 1, kids: [{ n: 2, kids: [{ n: 3, kids: [], extra: [7] }], extra: [8] }], extra: [9] }, n: 0 };
function f(x: P[], y: P[], k: i32): void { gw.n += 1; if (k > 0) { f(y, gw.c, k - 1); f(gw.b, x, k - 1); } }
function g(x: P[], y: P[], k: i32): void { gw.n += x.length; if (k > 0) h(y, gw.c, k - 1); }
function h(x: P[], y: P[], k: i32): void { gw.n += y.length; if (k > 0) g(gw.b, x, k - 1); }
function deeper(a: T, b: i32[], k: i32): void { tree.n += a.n + b.length; if (k > 0 && a.kids.length > 0) deeper(a.kids[0]!, a.extra, k - 1); tree.n += a.n * 10; b.push(k); }
export function case_0(): i32[] { f(gw.a, gw.b, 3); g(gw.a, gw.b, 3); deeper(tree.t, [], 4); return [gw.n, tree.n]; }`,
  ],
];

/** What is wrong with the verdict. Null for a program that is right or is not one of the language. */
function problem(verdict: Verdict | undefined): string | null {
  return verdict === undefined || verdict.kind === "defect" ? JSON.stringify(verdict) : null;
}

const jobs: readonly Job[] = PROGRAMS.map(([, text]) => jobOfSource(STD + text));
const randomJobs = (generate: (seed: number) => string, count: number): readonly Job[] => Array.from({ length: count }, (_, i) => jobOfSource(generate(i + 1)));
const judgeAll = (all: readonly Job[], stage: "owned" | "native"): readonly Verdict[] => {
  const batch = new Batch(all.map(({ source }) => source));
  return all.map((job, i) => judge(batch, i, job, stage));
};

test("programs of defects", () => {
  const verdicts = judgeAll(jobs, "owned");
  expect(PROGRAMS.flatMap(([name], i) => (verdicts[i]?.kind === "equal" ? [] : [`${name}: ${JSON.stringify(verdicts[i])}`]))).toEqual([]);
}, 60_000);

describe.each([
  { name: "a part of a value is taken, and another is kept", generate: randomTakenSource, accepted: 0.75 },
  { name: "a slot is read and gets another value", generate: randomSlotSource, accepted: 0.9 },
  { name: "an object is built from parts of another one", generate: randomObjectSource, accepted: 0.95 },
  { name: "several places of one object are arguments", generate: randomArgumentsSource, accepted: 0.55 },
])("random programs: $name", ({ generate, accepted }) => {
  const COUNT = 200;
  const NATIVE = 40;

  test("in the interpreter", () => {
    const verdicts = judgeAll(randomJobs(generate, COUNT), "owned");
    expect(verdicts.flatMap((verdict, i) => problem(verdict) === null ? [] : [`seed ${i + 1}: ${problem(verdict)}`])).toEqual([]);
    expect(verdicts.filter(({ kind }) => kind === "equal").length).toBeGreaterThan(COUNT * accepted);
  }, 120_000);

  test.skipIf(cargoPath() === undefined)("in native code", async () => {
    const all = [...jobs, ...randomJobs(generate, NATIVE)];
    const verdicts = await judgeNative(all, judgeAll(all, "native"));
    expect(verdicts.flatMap((verdict, i) => problem(verdict) === null ? [] : [`${i < jobs.length ? PROGRAMS[i]?.[0] : `seed ${i - jobs.length + 1}`}: ${problem(verdict)}`])).toEqual([]);
  }, 300_000);
});
