// What a call writes of its argument, for functions that lend parts of their parameter to
// themselves and to each other: such a part can be at any depth, so the verifier searches
// along one place and lists no paths. The counter bounds the work of the searches.

import { expect, test } from "bun:test";
import type { MirProgram, Place } from "../../../microts/compiler/mir/nodes.ts";
import type { PassedOn, PlaceUses } from "../../../microts/compiler/mir/part-uses.ts";
import { PartUses } from "../../../microts/compiler/mir/part-uses.ts";
import { op, proj } from "../../../microts/compiler/mir/construct.ts";
import { verifyMir, type VerifyStatistics } from "../../../microts/compiler/mir/verify.ts";
import { forEachStmt } from "../../../microts/compiler/mir/visit.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { bug } from "../../../microts/compiler/support/assert.ts";
import { type FnId, idOf, type MirLocalId, type TyId } from "../../../microts/compiler/support/ids.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";

const STD = 'import type { i32 } from "@pocketjs/framework/solid/std";\n';

function built(text: string): { readonly mir: MirProgram; readonly types: TypeInterner } {
  const compiled = new Batch([text]).compile(0);
  return compiled.kind === "accepted" ? compiled.built.unit : bug(`the program is ${compiled.kind}`);
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * Makes each loop over the local `own` of a function run over a place below the parameter of
 * the function, and returns how many there were. The lowering asks a coarser question than
 * the verifier, so it writes such a loop only where no call is near.
 */
function redirect({ fns }: MirProgram, types: TypeInterner, steps: readonly (string | number)[]): number {
  let count = 0;
  for (const fn of fns) {
    const [param] = fn.params;
    if (fn.body === null || param === undefined) continue;
    forEachStmt(fn.body, (stmt) => {
      if (stmt.kind !== "forEach" || stmt.source.kind === "const") return;
      const { base } = stmt.source.place;
      if (base.kind !== "local" || fn.locals.get(base.local).name !== "own") return;
      const path = steps.map((step) => (typeof step === "string" ? proj.field(step) : proj.index(op.int(step, types.i32))));
      stmt.source = op.read({ base: { kind: "local", local: param }, proj: path, ty: stmt.source.place.ty });
      count++;
    });
  }
  return count;
}

/** `n` types that contain each other, and functions that write below their parameters through all of them. */
function mutual(n: number): string {
  const all = range(n);
  const types = all.map((i) => `interface T${i} { n: i32; ids: i32[]; ${all.map((j) => `k${j}: T${j}[];`).join(" ")} }`);
  const fns = all.map((i) => `function w${i}(t: T${i}): void { t.n++; const own: i32[] = [1]; for (const c of own) { w${i}(t); t.n += c; } ${all.map((j) => `if (t.k${j}.length > 0) w${j}(t.k${j}[0]!);`).join(" ")} }`);
  return `${STD}${types.join("\n")}\n${fns.join("\n")}\nexport function f(): i32 { const t: T0 = { n: 3, ids: [], ${all.map((j) => `k${j}: []`).join(", ")} }; w0(t); return t.n; }\n`;
}

test("the work for types that contain each other grows with the size of the program", () => {
  for (const n of [4, 8, 16, 32]) {
    const { mir, types } = built(mutual(n));
    // Whether a call writes the numbers of an object two levels down depends on every function.
    expect(redirect(mir, types, ["k0", 0, "k1", 0, "ids"])).toBe(n);
    const statistics: VerifyStatistics = { visited: 0 };
    expect(verifyMir(mir, types, { statistics })).toEqual([]);
    expect(statistics.visited).toBeGreaterThan(n * n);
    // Each function asks one question about a place of five steps, which visits each of the n
    // functions at most once for each number of steps. A visit looks at what the function writes
    // itself and at what it lends, and both grow with n.
    expect(statistics.visited).toBeLessThanOrEqual(n * 6 * n * (n + 8));
  }
}, 60_000);

test.each([["ids", 0], ["log", 1]] as const)("a recursive function that writes `log` at every depth, in a loop over the %s of an object ten levels down", (field, issues) => {
  const { mir, types } = built(`${STD}interface N { n: i32; ids: i32[]; log: i32[]; kids: N[] }
function walk(t: N): void { t.log.push(t.n); if (t.kids.length > 0) walk(t.kids[0]!); }
function deep(t: N): i32 { let sum: i32 = 0; const own: i32[] = [1]; for (const i of own) { walk(t); sum += i; } return sum; }
export function f(): i32 { const t: N = { n: 1, ids: [1], log: [], kids: [] }; return deep(t); }
`);
  expect(redirect(mir, types, [...range(10).flatMap(() => ["kids", 0]), field])).toBe(1);
  expect(verifyMir(mir, types).map(({ rule, message }) => `${rule}: ${message}`)).toEqual(range(issues).map(() => "loop-source: the body of a loop writes the array it runs over"));
});

// ---- The search itself ----

const ty = idOf<TyId>(0);
const below = (...steps: readonly string[]): Place => ({ base: { kind: "local", local: idOf<MirLocalId>(0) }, proj: steps.map((name) => (name === "*" ? proj.index(op.int(0, ty)) : proj.field(name))), ty });
const lend = (callee: number, ...steps: readonly string[]): PassedOn => ({ place: below(...steps), callee: idOf<FnId>(callee), param: 0 });

function searches(uses: readonly (PlaceUses | null)[]) {
  const counted = { work: 0 };
  const parts = new PartUses((fn) => uses[fn] ?? null, (work) => void (counted.work += work));
  return { counted, meets: (callee: number, lent: readonly string[], place: readonly string[]) => parts.meets({ places: [], passed: [lend(callee, ...lent)] }, below(...place)) };
}

test("the parts two functions reach through each other", () => {
  // f0 writes `v` and lends `a` to f1, which lends `b` to f0: f0 writes (a.b)*.v.
  const { meets } = searches([{ places: [below("v")], passed: [lend(1, "a")] }, { places: [], passed: [lend(0, "b")] }]);
  const ab = (n: number) => range(n).flatMap(() => ["a", "b"]);
  for (const n of [0, 1, 7, 30]) {
    expect(meets(0, ["x"], ["x", ...ab(n), "v"])).toBe(true);
    expect(meets(0, ["x"], ["x", ...ab(n), "w"])).toBe(false);
    expect(meets(0, ["x"], ["x", ...ab(n), "b"])).toBe(false);
    // Something below the place is written.
    expect(meets(0, ["x"], ["x", ...ab(n)])).toBe(true);
    expect(meets(0, ["x"], ["x", ...ab(n), "v", "inside"])).toBe(true);
  }
  // The place is around what is lent, or beside it.
  expect(meets(0, ["x", "y"], ["x"])).toBe(true);
  expect(meets(0, ["x", "y"], ["x", "z"])).toBe(false);
});

test("a function that lends its parameter to itself and writes nothing, and one that is not known", () => {
  const { meets } = searches([{ places: [], passed: [lend(0, "a"), lend(0)] }, null, { places: [], passed: [lend(1, "a")] }]);
  expect(meets(0, [], [])).toBe(false);
  expect(meets(1, ["x"], ["x", "y"])).toBe(true);
  expect(meets(2, ["x"], ["x", "a", "y"])).toBe(true);
  expect(meets(2, ["x"], ["x", "b"])).toBe(false);
});

test("the search visits a parameter once for each number of steps", () => {
  const n = 12;
  // Each function lends the same field to all of them, so there are n^30 ways along the place.
  const all: PlaceUses[] = range(n).map(() => ({ places: [below("v")], passed: range(n).map((i) => lend(i, "a")) }));
  const { counted, meets } = searches(all);
  expect(meets(0, [], [...range(30).map(() => "a"), "w"])).toBe(false);
  expect(counted.work).toBeLessThanOrEqual(31 * n * (n + 2));
});
