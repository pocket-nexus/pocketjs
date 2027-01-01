// The pass on random programs: both verifiers accept the result, and it does the same in
// the interpreter. About 3 seconds.

import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { assignOwnership } from "../../../microts/compiler/passes/ownership/index.ts";
import { parse } from "../passes/kit.ts";
import { randomProgram } from "../passes/random-program.ts";
import { issuesOf, observe } from "./kit.ts";
import { randomOwnershipProgram } from "./random-program.ts";

/** How many of the programs ran to an end, the ones that trap included. */
function compare(rounds: number, generate: (seed: number) => string, calls: readonly (readonly number[])[] = [[]]): number {
  let compared = 0;
  for (let seed = 1; seed <= rounds; seed++) {
    const text = generate(seed);
    const parsed = parse(text);
    computeEffects(parsed.program);
    // A generator does not know every rule of the phase.
    const before = issuesOf(parsed).length > 0 ? null : observe(parsed, calls);
    if (before === null) continue;
    try {
      assignOwnership(parsed.program, { types: parsed.types });
      expect(issuesOf(parsed)).toEqual([]);
      const after = observe(parsed, calls);
      if (after === null) continue;
      expect(after).toEqual([...before]);
    } catch (e) {
      throw new Error(`seed ${seed}:\n${text}\n\nafter:\n${printProgram(parsed.program, parsed.types)}`, { cause: e });
    }
    compared++;
  }
  return compared;
}

describe("a program does the same before and after", () => {
  test("values that are no bitwise copies, in locals and in state", () => {
    expect(compare(250, randomOwnershipProgram)).toBeGreaterThan(245);
  }, 30_000);

  test("numbers, arrays and control flow", () => {
    expect(compare(600, (seed) => randomProgram(seed, "repr-selected"), [[0, 1], [2, -1]])).toBeGreaterThan(450);
  }, 30_000);
});
