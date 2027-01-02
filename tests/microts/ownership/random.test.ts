// The pass on random programs, with the other pass the pipeline runs before and after it: the
// verifiers accept the result, and it does the same in the interpreter. About 20 seconds.

import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { assignOwnership } from "../../../microts/compiler/passes/ownership/index.ts";
import { simplify } from "../../../microts/compiler/passes/simplify.ts";
import { parse } from "../passes/kit.ts";
import { randomProgram } from "../passes/random-program.ts";
import { issuesOf, observe } from "./kit.ts";
import { randomPairsProgram } from "./random-pairs.ts";
import { randomPartsProgram } from "./random-parts.ts";
import { randomOwnershipProgram, randomPathsProgram } from "./random-program.ts";

interface Passes {
  /** Whether the program is simplified before it gets ownership, as the pipeline does. */
  readonly simplifyFirst: boolean;
}

/** How many of the programs ran to an end, the ones that trap included. */
function compare(seeds: readonly number[], generate: (seed: number) => string, { simplifyFirst }: Passes, calls: readonly (readonly number[])[] = [[]]): number {
  let compared = 0;
  for (const seed of seeds) {
    const text = generate(seed);
    const parsed = parse(text);
    computeEffects(parsed.program);
    // A generator does not know every rule of the phase.
    const before = issuesOf(parsed).length > 0 ? null : observe(parsed, calls);
    if (before === null) continue;
    try {
      if (simplifyFirst) simplify(parsed.program, { types: parsed.types });
      assignOwnership(parsed.program, { types: parsed.types });
      expect(issuesOf(parsed)).toEqual([]);
      const assigned = observe(parsed, calls);
      if (assigned !== null) expect(assigned).toEqual([...before]);
      simplify(parsed.program, { types: parsed.types });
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

const upTo = (count: number): readonly number[] => Array.from({ length: count }, (_, i) => i + 1);

describe.each([{ simplifyFirst: false }, { simplifyFirst: true }])("a program does the same before and after, %o", (passes) => {
  test("values that are no bitwise copies, in locals and in state", () => {
    expect(compare(upTo(250), randomOwnershipProgram, passes)).toBeGreaterThan(245);
  }, 60_000);

  test("values that several paths give a local", () => {
    expect(compare(upTo(250), randomPathsProgram, passes)).toBeGreaterThan(240);
  }, 60_000);

  test("calls with an object and a reference into it", () => {
    expect(compare(upTo(200), randomPartsProgram, passes)).toBe(200);
  }, 60_000);

  test("calls with two places that may be one", () => {
    expect(compare(upTo(300), randomPairsProgram, passes)).toBe(300);
  }, 60_000);

  test("numbers, arrays and control flow", () => {
    expect(compare(upTo(300), (seed) => randomProgram(seed, "repr-selected"), passes, [[0, 1], [2, -1]])).toBeGreaterThan(225);
  }, 60_000);
});

// Programs in which the code `simplify` removes after the pass was what a copy or the mode
// of an operand rested on.
test.each([825, 1050, 1690, 2121, 2992])("the program of the seed %i, simplified after the pass", (seed) => {
  expect(compare([seed], randomOwnershipProgram, { simplifyFirst: true })).toBe(1);
});
