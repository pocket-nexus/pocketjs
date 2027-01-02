// The work of the ownership pass grows with the size of a body and not with its square.
// The steps the pass counts are the same on every machine.

import { expect, test } from "bun:test";
import { compile } from "../../../microts/compiler/driver/compile.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { memorySourceHost } from "../../../microts/compiler/driver/source-host.ts";
import { assignOwnership } from "../../../microts/compiler/passes/ownership/index.ts";
import { VIRTUAL } from "../syntax/fixtures.ts";

const base = nodeSourceHost();
const IMPORT = 'import type { i32 } from "@pocketjs/framework/solid/std";\n';
const repeat = (count: number, text: (i: number) => string): string => Array.from({ length: count }, (_, i) => text(i)).join("");

/** Programs in which one thing occurs `n` times: in one body, or in one group of functions. */
const SHAPES: readonly (readonly [name: string, text: (n: number) => string])[] = [
  [
    "the records of an array literal",
    (n) => `interface R { id: i32; name: string; at: [i32, i32]; w?: i32 }
export const rows: R[] = [
${repeat(n, (i) => `  { id: ${i}, name: "row ${i}", at: [${i}, ${i * 2}]${i % 3 === 0 ? ", w: 1" : ""} },\n`)}];`,
  ],
  [
    "records and branches in one function",
    (n) => `interface P { x: i32; name: string }
export function f(): i32 {
  const ps: P[] = [{ x: 1, name: "a" }];
  let sum: i32 = 0;
  let text = "";
${repeat(n, (i) => `  const p${i}: P = { x: sum, name: text };
  if (sum > ${i}) p${i}.x += ps[0]!.x;
  else text = text.slice(0, 4) + p${i}.name;
  sum = (sum + p${i}.x) % 1000;
`)}  return sum;
}`,
  ],
  [
    "methods that call each other",
    (n) => `class Big {
  xs: i32[] = [1, 2, 3];
  names: string[] = [];
  n: i32 = 0;
${repeat(n, (i) => `  m${i}(d: i32): i32 {
    if (d <= 0) return this.n;
    this.n += this.xs[${i % 3}]!;
    if (this.names.length < 9) this.names.push("m${i}");
    return this.m${(i + 1) % n}(d - 1) + 1;
  }
`)}}
export function f(): i32 { return new Big().m0(3); }`,
  ],
  [
    "references into the state",
    (n) => `interface P { x: i32; name: string }
const s: { a: P; b: P; n: i32; log: string[] } = { a: { x: 1, name: "a" }, b: { x: 2, name: "b" }, n: 0, log: [] };
export function f(): i32 {
${repeat(n, (i) => `  const p${i} = s.a;
  s.n += p${i}.x;
  if (s.n > ${i}) s.log.push(p${i}.name);
  s.b.name = s.a.name + "${i}";
`)}  return s.n;
}`,
  ],
  [
    "values each path chooses",
    (n) => `interface P { x: i32; name: string }
export function f(): i32 {
  const a: P = { x: 1, name: "a" };
  const out: i32[] = [];
${repeat(n, (i) => `  const v${i} = out.length > ${i} ? a.name : "x" + out.length;
  out.push(v${i}.length);
`)}  return out.length + a.x;
}`,
  ],
  [
    "parts that are read after their value is given away",
    (n) => `interface P { x: i32; name: string }
export function f(): i32 {
  const list: P[] = [];
  let sum: i32 = 0;
${repeat(n, (i) => `  const p${i}: P = { x: ${i}, name: "n" + sum };
  list.push(p${i});
  sum = (sum + p${i}.x) % 1000;
`)}  return list.length + sum;
}`,
  ],
  [
    "payloads and values that are replaced",
    (n) => `type U = { kind: "a"; s: string } | { kind: "b"; n: i32; t: string };
function make(i: i32): U { return i % 2 === 0 ? { kind: "a", s: "s" + i } : { kind: "b", n: i, t: "t" }; }
export function f(): i32 {
  const out: string[] = [];
  let u: U = make(0);
${repeat(n, (i) => `  if (u.kind === "a") out.push(u.s);
  const o${i} = u;
  u = make(${i});
  if (o${i}.kind === "b") out.push(o${i}.t);
`)}  return out.length;
}`,
  ],
  [
    "loops over one array",
    (n) => `interface P { x: i32; name: string }
export function f(): i32 {
  const ps: P[] = [{ x: 1, name: "a" }, { x: 2, name: "b" }];
  const names: string[] = [];
${repeat(n, (i) => `  for (const p of ps) {
    if (p.x > ${i % 5}) { p.x -= 1; names.push(p.name); } else p.x += 2;
  }
`)}  return names.length;
}`,
  ],
  [
    "functions that lend a parameter on",
    (n) => `interface P { x: i32; names: string[] }
${repeat(n, (i) => `function g${i}(p: P, s: string): string {
  p.x += ${i % 3};
  return ${i + 1 < n ? `p.x > 5 ? s : g${i + 1}(p, s)` : "s"};
}
`)}export function f(): i32 { const p: P = { x: 0, names: [] }; return g0(p, "q").length + p.x; }`,
  ],
  [
    "objects that are built for a call",
    (n) => `interface P { x: i32; name: string }
interface N { name: string }
const s: { ps: P[]; n: i32 } = { ps: [{ x: 1, name: "a" }], n: 0 };
function size(of: N): i32 { return of.name.length; }
export function f(): i32 {
${repeat(n, (i) => `  s.n += size({ name: s.ps[0]!.name }) + ${i};
`)}  return s.n;
}`,
  ],
  [
    "objects for parameters that can be absent",
    (n) => `interface P { x: i32; name: string }
const s: { ps: P[]; n: i32 } = { ps: [{ x: 1, name: "a" }], n: 0 };
function size(of: P | null): i32 { return of === null ? 0 : of.name.length; }
function mark(to?: P): void { if (to !== undefined) to.x += 1; }
export function f(): i32 {
${repeat(n, (i) => `  for (const p of s.ps) s.n += size(p) + ${i};
  mark();
  mark(s.ps[0]!);
`)}  return s.n + size(null);
}`,
  ],
];

function stepsFor(text: string): number {
  const entry = `${VIRTUAL}/main.ts`;
  const { products, session } = compile({ entry, host: memorySourceHost({ [entry]: IMPORT + text }, { base }), options: { verify: false, stopAfter: "simplify" } });
  const { mir, types } = products;
  if (mir === undefined || types === undefined) throw new Error(session.diagnostics.all().map(({ code, message }) => `${code} ${message}`).join("\n"));
  return assignOwnership(mir, { types, optionalReferences: true }).steps;
}

test.each(SHAPES.map(([name, text]) => [name, text] as const))("the steps are in proportion to the number of %s", (_, text) => {
  const [few, more, most] = [40, 80, 160].map((n) => stepsFor(text(n))) as [number, number, number];
  // The steps for each repetition, without what does not depend on their number.
  expect((most - more) / 80).toBeLessThan(((more - few) / 40) * 1.1);
  expect(more).toBeGreaterThan(few);
});
