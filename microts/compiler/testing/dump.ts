// Writes the MIR of each case of a suite, for work on the stages behind the lowering.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ForceSet } from "../driver/force.ts";
import { STAGE_OF_PHASE } from "../driver/stages-mir.ts";
import type { MirPhase } from "../mir/nodes.ts";
import { discoverSuite, type HeadlessCase } from "./cases.ts";
import { failureOf, HeadlessPrograms } from "./headless.ts";
import { isCompiled } from "./runner.ts";

/** The dump that has the MIR of a phase. */
const DUMP_OF_PHASE = { built: "mir-built", owned: "mir-owned" } as const satisfies Partial<Record<MirPhase, string>>;
export type DumpPhase = keyof typeof DUMP_OF_PHASE;

export function isDumpPhase(text: string): text is DumpPhase {
  return Object.hasOwn(DUMP_OF_PHASE, text);
}

export interface DumpOptions {
  readonly phase: DumpPhase;
  /** Created when it does not exist. */
  readonly out: string;
  /** Run the named cases only. */
  readonly cases?: readonly string[];
  readonly force?: ForceSet;
}

export interface DumpedCase {
  readonly name: string;
  /** Why the case has no file: the stage that stopped it and the message. Null for a case that has one. */
  readonly failure: string | null;
}

/** Writes `<case>.mir` for each case of the core language that reaches the phase. */
export function dumpSuite(suiteDirectory: string, { phase, out, cases: selected, force = new Set() }: DumpOptions): readonly DumpedCase[] {
  const suite = discoverSuite(suiteDirectory);
  const cases = suite.cases.filter((testCase): testCase is HeadlessCase => isCompiled(testCase) && (selected?.includes(testCase.name) ?? true));
  if (cases.length === 0) return [];
  mkdirSync(out, { recursive: true });
  const programs = new HeadlessPrograms(suite.directory, cases.map(({ entry }) => entry));
  return cases.map(({ name, entry }) => {
    const compilation = programs.compile(entry, { force, emit: [DUMP_OF_PHASE[phase]], stopAfter: STAGE_OF_PHASE[phase] });
    const text = compilation.result.dumps.get(DUMP_OF_PHASE[phase]);
    if (text !== undefined) writeFileSync(join(out, `${name}.mir`), text);
    return { name, failure: failureOf(compilation) };
  });
}
