// Runs programs in the interpreter before and after a pass. About 2 seconds.

import { describe, expect, test } from "bun:test";
import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { Interpreter, MirTrap } from "../../../microts/compiler/mir/interp.ts";
import type { MirPhase } from "../../../microts/compiler/mir/nodes.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { lowerReactive } from "../../../microts/compiler/passes/lower-reactive.ts";
import { selectRepr } from "../../../microts/compiler/passes/repr.ts";
import { simplify } from "../../../microts/compiler/passes/simplify.ts";
import { CompilerBug } from "../../../microts/compiler/support/assert.ts";
import { expectValid, parse, type Parsed, type Pass } from "./kit.ts";
import { randomProgram } from "./random-program.ts";

const ARGUMENTS = [
  [0, 1],
  [2, -1],
] as const;

/** What a run shows: the result or the trap of each call of `f`, and the log. */
function observe({ program, types }: Parsed): readonly string[] {
  return ARGUMENTS.flatMap((args) => {
    const seen: string[] = [];
    const interpreter = new Interpreter(program, types, { log: (text) => void seen.push(text), random: () => 0, now: () => 0 }, { stepLimit: 100_000 });
    try {
      interpreter.init();
      seen.push(`= ${interpreter.text(interpreter.callExport("f", args))}`);
    } catch (e) {
      if (!(e instanceof MirTrap)) throw e;
      seen.push(`trap ${e.reason}`);
    }
    return seen;
  });
}

/** Null when the program breaks a rule of its phase: the generator does not know them all. */
function usable(text: string, phase: MirPhase): { readonly parsed: Parsed; readonly before: readonly string[] } | null {
  const parsed = parse(text);
  computeEffects(parsed.program);
  if (verifyMir(parsed.program, parsed.types).length > 0) return null;
  try {
    return { parsed, before: observe(parsed) };
  } catch (e) {
    if (phase === "owned" && e instanceof CompilerBug) return null;
    throw e;
  }
}

function expectSameBehaviour(phase: "view-lowered" | "repr-selected" | "owned", rounds: number, ...passes: readonly Pass[]): number {
  let compared = 0;
  for (let seed = 1; seed <= rounds; seed++) {
    const text = randomProgram(seed, phase);
    const run = usable(text, phase);
    if (run === null) continue;
    const { parsed, before } = run;
    for (const pass of passes) pass(parsed.program, { types: parsed.types });
    expectValid(parsed);
    try {
      expect(observe(parsed)).toEqual([...before]);
    } catch (e) {
      throw new Error(`seed ${seed}:\n${text}\n\nafter:\n${printProgram(parsed.program, parsed.types)}`, { cause: e });
    }
    compared++;
  }
  return compared;
}

describe("a program does the same before and after", () => {
  test("simplify, before the ownership pass", () => {
    expect(expectSameBehaviour("repr-selected", 1500, simplify)).toBeGreaterThan(700);
  });

  test("simplify, in the phase owned", () => {
    expect(expectSameBehaviour("owned", 1500, simplify)).toBeGreaterThan(300);
  });

  test("the reactive lowering and the selection of representations", () => {
    expect(expectSameBehaviour("view-lowered", 300, lowerReactive, selectRepr, simplify)).toBeGreaterThan(100);
  });
});
