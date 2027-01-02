// What the tests of the ownership pass and of its verifier share.

import { computeEffects } from "../../../microts/compiler/analysis/effects.ts";
import { Interpreter, MirTrap } from "../../../microts/compiler/mir/interp.ts";
import type { MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import { verifyOwned } from "../../../microts/compiler/mir/verify-owned.ts";
import { verifyMir } from "../../../microts/compiler/mir/verify.ts";
import { assignOwnership, clonesOf } from "../../../microts/compiler/passes/ownership/index.ts";
import type { PassContext } from "../../../microts/compiler/passes/pass-context.ts";
import { parse, type Parsed } from "../passes/kit.ts";

/** Both verifiers, one line for each issue. */
export function issuesOf({ program, types }: Parsed): readonly string[] {
  const issues = verifyMir(program, types);
  return (issues.length > 0 || program.phase !== "owned" ? issues : verifyOwned(program, types)).map(({ rule, message, stmt }) => `${rule}: ${message} at ${stmt}`);
}

/** A valid program in the phase "repr-selected". */
export function input(text: string): Parsed {
  const parsed = parse(text);
  computeEffects(parsed.program);
  const issues = issuesOf(parsed);
  if (issues.length > 0) throw new Error(`the program is not valid before the pass:\n${issues.join("\n")}`);
  return parsed;
}

export function owned(text: string, options: Omit<PassContext, "types"> = {}): Parsed {
  const parsed = input(text);
  assignOwnership(parsed.program, { ...options, types: parsed.types });
  return parsed;
}

/** One directive for each line of `after`. Each function follows its first line without a gap. */
export function directives(after: string): string {
  return after.split("\n").map((line) => `// ${line.startsWith("fn ") ? "CHECK" : "CHECK-NEXT"}: ${line.trim()}`).join("\n");
}

/** "function reason" for each copy. */
export function copiesOf(program: MirProgram): readonly string[] {
  return clonesOf(program).map(({ fn, reason }) => `${program.fns.get(fn).name} ${reason}`);
}

/**
 * What a run shows: the log, each exported function called in order with each list of
 * arguments, and every exported variable after each call. The run ends at a trap. Which of two traps within
 * one statement comes first is not defined, so the reason is left out. Null when the run
 * does not end within the limit, which counts statements the pass adds.
 */
export function observe({ program, types }: Parsed, calls: readonly (readonly number[])[] = [[]]): readonly string[] | null {
  const seen: string[] = [];
  const interpreter = new Interpreter(program, types, { log: (text) => void seen.push(text), random: () => 0, now: () => 0 }, { stepLimit: 100_000 });
  try {
    interpreter.init();
    for (const { kind, name } of program.exports) {
      if (kind !== "fn") continue;
      for (const args of calls) {
        seen.push(`${name}: ${interpreter.text(interpreter.callExport(name, args))}`);
        for (const item of program.exports) if (item.kind === "state") seen.push(`${item.name} = ${interpreter.text(interpreter.readExport(item.name))}`);
      }
    }
  } catch (e) {
    if (!(e instanceof MirTrap)) throw e;
    if (e.reason === "step-limit") return null;
    seen.push("trap");
  }
  return seen;
}
