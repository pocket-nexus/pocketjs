// The pass separates the arguments of the calls of a body and replaces the references that
// are in the way of something, in turns, until a turn changes nothing. Each turn but the last
// takes a reference, a loop over references or a bind away, or the reference the operands of
// one call are derived from, which that call does not get again. So their number bounds the
// turns, on every program.

import { expect, test } from "bun:test";
import type { FnId } from "../../../microts/compiler/support/ids.ts";
import type { MirFn } from "../../../microts/compiler/mir/nodes.ts";
import { forEachStmt, rvalueOf } from "../../../microts/compiler/mir/visit.ts";
import { mirStagesFrom } from "../../../microts/compiler/driver/stages-mir.ts";
import { assignOwnership } from "../../../microts/compiler/passes/ownership/index.ts";
import { Batch } from "../../../microts/compiler/testing/fuzz/batch.ts";
import { randomArgumentsSource } from "./source-arguments.ts";
import { STD } from "./source-choices.ts";
import { randomTakenSource } from "./source-taken.ts";

/** What a turn can take away. The pass turns a loop into a reference, and values into references, before it takes them away. */
function boundOf(fn: MirFn): number {
  let count = 1;
  if (fn.body === null) return count;
  forEachStmt(fn.body, (stmt) => {
    const value = rvalueOf(stmt);
    if (stmt.kind === "let" || value?.kind === "call" || value?.kind === "rt") count++;
    if (stmt.kind === "forEach" || stmt.kind === "sortBy") count += 2;
    if (stmt.kind === "match") count += stmt.arms.length;
  });
  return count;
}

interface Turns {
  readonly name: string;
  readonly turns: number;
  readonly bound: number;
}

/** The turns of each function of each program. Null for a program that is rejected. */
function turnsOf(texts: readonly string[]): readonly (readonly Turns[] | null)[] {
  const batch = new Batch(texts);
  return texts.map((_, i) => {
    const compiled = batch.compile(i);
    if (compiled.kind !== "accepted") return null;
    const { unit, session } = compiled.built;
    for (const stage of mirStagesFrom("built")) {
      if (stage.name === "ownership") break;
      stage.run(unit, session);
    }
    const { mir, types } = unit;
    const bounds = new Map<FnId, number>([...mir.fns].map((fn) => [fn.id, boundOf(fn)]));
    const most = Math.max(...bounds.values());
    const { rounds } = assignOwnership(mir, { types });
    // The functions the pass adds are copies of the others.
    return [...rounds].map(([fn, turns]) => ({ name: mir.fns.get(fn).name, turns, bound: bounds.get(fn) ?? most }));
  });
}

test("one element for two parameters, in many calls of one function", () => {
  const calls = (n: number) => Array.from({ length: n }, (_, i) => `  sum += put(all[${i % 2}]!, all[${i % 2}]!);`).join("\n");
  const program = (n: number) => `${STD}interface P { n: i32 }
interface Q { ps: P[]; n: i32; ns: i32[] }
const all: Q[] = [{ ps: [{ n: 1 }], n: 7, ns: [3] }, { ps: [{ n: 1 }], n: 7, ns: [3] }];
function put(a: Q, b: Q): i32 { const k = a.ns[0]!; a.ps[0] = { n: b.n }; return k; }
export function f(): i32 {
  let sum: i32 = 0;
${calls(n)}
  return sum;
}`;
  const turns = turnsOf([1, 10, 40].map(program)).map((fns) => fns?.find(({ name }) => name === "f")?.turns);
  // The calls have nothing to do with each other.
  expect(turns).toEqual([1, 1, 1]);
});

test.each([["several places of one object", randomArgumentsSource], ["parts of values", randomTakenSource]] as const)("random programs with %s", (_, generate) => {
  const all = turnsOf(Array.from({ length: 60 }, (_, i) => generate(1001 + i))).flatMap((fns) => (fns === null ? [] : [fns]));
  expect(all.flat().filter(({ turns, bound }) => turns > bound)).toEqual([]);
  expect(all.length).toBeGreaterThan(25);
}, 60_000);
