// The lists of paths and pairs that grow until they are stable. A limit replaces entries by
// fewer ones that stand for them, and a replaced entry that comes back must not be added again:
// the list would grow to the limit and shrink without end.

import { expect, test } from "bun:test";
import { withoutCovered } from "../../../microts/compiler/analysis/alias-cover.ts";
import { indexOf, ORIGIN, term, UNKNOWN } from "../../../microts/compiler/analysis/alias-index.ts";
import { type Cause, type Dup, limited, WidenedPairs } from "../../../microts/compiler/analysis/alias-pairs.ts";
import { PathSpace } from "../../../microts/compiler/analysis/alias-path-space.ts";
import { type Path, rootPath, samePath, standsFor, type Step } from "../../../microts/compiler/analysis/alias-paths.ts";
import type { Span } from "../../../microts/compiler/support/span.ts";
import { analyse } from "./alias-kit.ts";

const { aliases } = analyse("interface N { n: i32; list: N[] }\nconst tree: N = { n: 1, list: [] };\nexport function main(): i32 { return tree.n; }");
const paths = new PathSpace(aliases.program, aliases.lowered.types);
const global = [...aliases.program.defs].find((def) => def.kind === "global" && def.name === "tree");
if (global === undefined) throw new Error("the program has no variable");
const root = rootPath(paths.roots.global(global.id));
const span: Span = global.span;
const cause: Cause = { span, origin: "stored", local: null, width: false, inside: null, isComputed: false };

const field = (name: string): Step => ({ kind: "field", name });
const at = (position: number | null): Step => ({ kind: "elem", index: position === null ? UNKNOWN : indexOf(term(ORIGIN, position)) });
const path = (...steps: readonly Step[]): Path => paths.extend(root, { steps, deep: false });
const pair = (a: Path, b: Path): Dup => ({ a, b, cause, when: null });

test("a deep path stands for what is below it, another one for its slot", () => {
  const element = path(field("list"), at(null));
  const below = path(field("list"), at(0), field("n"));
  expect(standsFor({ ...element, deep: true }, below)).toBe(true);
  expect(standsFor(element, below)).toBe(false);
  expect(standsFor(element, path(field("list"), at(3)))).toBe(true);
  expect(standsFor(path(field("list"), at(3)), element)).toBe(false);
  expect(standsFor(element, { ...element, deep: true })).toBe(false);
});

test("a read stands for what is below it, a write only when its path is deep", () => {
  const entries = [path(field("list"), at(0), field("n")), path(field("list"))].map((one) => ({ path: one }));
  expect(withoutCovered(entries, paths, "reads").map((entry) => entry.path)).toEqual([path(field("list"))]);
  expect(withoutCovered(entries, paths, "writes")).toHaveLength(2);
  expect(withoutCovered([...entries, { path: { ...root, deep: true } }], paths, "writes")).toHaveLength(1);
});

test("a pair that the limit has replaced is not added again", () => {
  const many = Array.from({ length: 300 }, (_, i) => pair(path(field("list"), at(i)), path(field("list"), at(i + 1), field("list"), at(i))));
  const fewer = limited(many, paths);
  expect(fewer).toHaveLength(1);
  const widened = new WidenedPairs(fewer);
  expect(many.every((one) => widened.add(one) === null)).toBe(true);
  expect(widened.pairs).toHaveLength(1);
});

test("a shorter path passes two objects of a type and stands for the longer one", () => {
  const long = path(field("list"), at(1), field("list"), at(2), field("n"));
  const short = paths.shortened(long);
  expect(samePath(short, { ...path(field("list"), at(1)), deep: true })).toBe(true);
  expect(standsFor(short, long)).toBe(true);
  expect(paths.shortened(path(field("list"), at(1)))).toEqual(path(field("list"), at(1)));
});

test("a shortened path has few steps also where no type contains itself", () => {
  const nested = analyse("interface A { n: i32 } interface B { l: A; r: A } interface C { l: B; r: B } interface D { l: C; r: C } interface E { l: D; r: D } const top: E[] = []; export function main(): i32 { return top.length; }");
  const space = new PathSpace(nested.aliases.program, nested.aliases.lowered.types);
  const top = [...nested.aliases.program.defs].find((def) => def.kind === "global" && def.name === "top");
  if (top === undefined) throw new Error("the program has no variable");
  const long = space.extend(rootPath(space.roots.global(top.id)), { steps: [at(0), field("l"), field("r"), field("l"), field("r"), field("n")], deep: false });
  expect(long.steps).toHaveLength(6);
  const short = space.shortened(long);
  expect(short.deep).toBe(true);
  expect(short.steps.length).toBeLessThan(5);
  expect(standsFor(short, long)).toBe(true);
  expect(space.shortened(short)).toEqual(short);
});

test("the slots behind a write are found where there are more of them than the search tells apart", () => {
  const cases = 20;
  // Each alternative moves the object by another number of positions. It is then replaced there, in all of them but `kept`.
  const moved = (kept: number | null): readonly string[] =>
    analyse(
      [
        "interface P { n: i32 } const keep: { v: P } = { v: { n: 0 } };",
        "export function main(k: i32): i32 { const xs: P[] = [{ n: 1 }]; keep.v = xs[0]!; keep.v.n = 5;",
        ...Array.from({ length: cases }, (_, i) => `if (k === ${i}) { ${"xs.unshift({ n: 1 });".repeat(i)} } else`),
        "{ xs.unshift({ n: 1 }); } switch (k) {",
        ...Array.from({ length: cases }, (_, i) => `case ${i}: ${i === kept ? "" : `xs.length = 0; xs.push({ n: 2 });`} break;`),
        "default: xs.length = 0; xs.push({ n: 2 }); break; } return xs[0]!.n; }",
      ].join("\n"),
    ).errors;
  expect(moved(null)).toEqual([]);
  expect(moved(cases - 1)).toHaveLength(1);
}, 10_000);

test("a test that is spread over more functions than the analysis reads narrows once and not again", () => {
  const through = (functions: number): readonly string[] =>
    analyse(
      [
        'type S = { kind: "circle"; r: i32 } | { kind: "dot" }; interface O { s: S }',
        'function is1(s: S): s is { kind: "circle"; r: i32 } { return s.kind === "circle"; }',
        ...Array.from({ length: 4 }, (_, i) => `function is${i + 2}(s: S): s is { kind: "circle"; r: i32 } { return is${i + 1}(s); }`),
        'function dot(o: O): void { o.s = { kind: "dot" }; }',
        `export function main(o: O): i32 { if (o.s.kind !== "circle") return 0; dot(o); if (is${functions}(o.s)) return o.s.r; return 1; }`,
      ].join("\n"),
    ).errors;
  expect(through(3)).toEqual([]);
  expect(through(4)).toHaveLength(1);
  expect(through(4)[0]).toStartWith("MT7033");
});
