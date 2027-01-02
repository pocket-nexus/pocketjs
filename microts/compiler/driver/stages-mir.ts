// The stages from MIR in the phase "built" to Rust, and the one that reads MIR from its
// text form. A pass rewrites the program in place, so its stage yields the unit it received.

import { computeEffects } from "../analysis/effects.ts";
import { type EmittedModule, emitModule } from "../backend/rust/emit.ts";
import type { FnId, TyId } from "../support/ids.ts";
import type { MirPhase, MirProgram } from "../mir/nodes.ts";
import { parseMir } from "../mir/parse.ts";
import { printProgram } from "../mir/print.ts";
import { assertMirValid, verifyMir } from "../mir/verify.ts";
import { assertOwned, verifyOwned } from "../mir/verify-owned.ts";
import { lowerReactive } from "../passes/lower-reactive.ts";
import { lowerTasks } from "../passes/lower-tasks.ts";
import { lowerView } from "../passes/lower-view.ts";
import { assignOwnership } from "../passes/ownership/index.ts";
import type { PassContext } from "../passes/pass-context.ts";
import { selectRepr } from "../passes/repr.ts";
import { simplify } from "../passes/simplify.ts";
import { bug } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import { NO_SPAN } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import { gapsOfEmitter, gapsOfPass, type LoweringPass, type MirGap } from "./mir-gaps.ts";
import type { Stage } from "./pipeline.ts";
import { clonesText, configText, type OmittedExport, omittedText } from "./reports.ts";
import type { WithAliases } from "./stages-front.ts";

/** The results of the stages before the lowering are absent for a program read from text. */
export interface MirUnit extends Partial<Omit<WithAliases, "types">> {
  readonly types: TypeInterner;
  /** Each pass changes this object. Its `phase` says how far it is. */
  readonly mir: MirProgram;
  /** Exports of the source the host cannot use. */
  readonly omitted: readonly OmittedExport[];
}

export interface EmitInput extends MirUnit {
  /** Types whose values the harness of a test prints. Absent outside of tests. */
  readonly canon?: readonly TyId[];
}

export interface RustUnit extends MirUnit {
  /** The module with the names of its parts, for the harness of a test. */
  readonly module: EmittedModule;
  /** The text of one Rust module. */
  readonly rust: string;
}

type Dumps = NonNullable<Stage<MirUnit, MirUnit>["dumps"]>;

/** A pass and the phase of the programs it takes. */
interface MirStage {
  readonly from: MirPhase;
  readonly stage: Stage<MirUnit, MirUnit>;
}

export const dumpMir = ({ mir, types }: MirUnit): string => printProgram(mir, types);

interface PassOptions {
  readonly dumps?: Dumps;
  /** For a pass that lowers a part of the language that is not built. */
  readonly lowers?: LoweringPass;
}

function pass(name: string, from: MirPhase, run: (program: MirProgram, context: PassContext) => void, { dumps = {}, lowers }: PassOptions = {}): MirStage {
  const stage: Stage<MirUnit, MirUnit> = {
    name,
    run(unit, { diagnostics }) {
      if (lowers !== undefined && reportGaps(name, gapsOfPass(lowers, unit.mir), diagnostics)) return null;
      run(unit.mir, { types: unit.types });
      return unit;
    },
    verify({ mir, types }) {
      assertMirValid(mir, types, name);
      // Every pass that runs on owned MIR keeps the rules of that phase.
      if (mir.phase === "owned") assertOwned(mir, types, name);
    },
    dumps,
  };
  return { from, stage };
}

/** Reports what a stage has no code for, and returns whether there is something. */
function reportGaps(stage: string, gaps: readonly MirGap[], diagnostics: Diagnostics): boolean {
  for (const { what, span } of gaps) diagnostics.error("MT7090", span, `${what} is not implemented in this version: the stage ${stage} has no code for it`);
  return gaps.length > 0;
}

/**
 * In order. The phase a pass leaves behind is the one the next pass takes. The first run of
 * `simplify` deletes evaluations whose operands would else need a copy; the second cleans up
 * what the ownership pass wrote.
 */
const MIR_STAGES: readonly MirStage[] = [
  pass("lower-tasks", "built", lowerTasks, { lowers: "lower-tasks" }),
  pass("lower-view", "tasks-lowered", lowerView, { lowers: "lower-view" }),
  pass("lower-reactive", "view-lowered", lowerReactive, { lowers: "lower-reactive" }),
  pass("repr", "reactive-lowered", selectRepr, { dumps: { "mir-repr": dumpMir } }),
  pass("simplify", "repr-selected", simplify),
  pass("ownership", "repr-selected", assignOwnership),
  pass("simplify-owned", "owned", simplify, {
    dumps: {
      "mir-owned": dumpMir,
      clones: ({ mir, types }, { sources }) => clonesText(mir, types, sources),
    },
  }),
];

/** The last stage that yields MIR of the phase. */
export const STAGE_OF_PHASE = { built: "lower", owned: "simplify-owned" } as const satisfies Partial<Record<MirPhase, string>>;

/** The passes for a program of the phase. */
export function mirStagesFrom(phase: MirPhase): readonly Stage<MirUnit, MirUnit>[] {
  const first = MIR_STAGES.findIndex(({ from }) => from === phase);
  if (first < 0) return bug(`no pass takes a program of the phase "${phase}"`);
  return MIR_STAGES.slice(first).map(({ stage }) => stage);
}

/** The one place that emits: the native runners of the tests take it too, so that what it reads of the session holds there. */
export const emitStage: Stage<EmitInput, RustUnit> = {
  name: "emit",
  run({ canon = [], ...unit }, { app, diagnostics }) {
    if (reportGaps("emit", gapsOfEmitter(unit.mir, unit.types), diagnostics)) return null;
    const module = emitModule(unit.mir, unit.types, { assetRoot: app.rootDir, canon });
    return { ...unit, module, rust: omittedText(unit.omitted) + module.text };
  },
  dumps: { rust: ({ rust }) => rust },
};

/**
 * Reads MIR of the phase from its text form. The lists of capabilities are computed, so a
 * handwritten program can leave them out. The text comes from outside the compiler: what is
 * wrong with it is an error of the input and not a CompilerBug. The dump of a phase that the
 * text already has is made here, in place of the pass that leads to the phase.
 */
export function parseStage(phase: MirPhase): Stage<string, MirUnit> {
  const dumps: Dumps = phase === "built" ? { "mir-built": dumpMir } : phase === "repr-selected" ? { "mir-repr": dumpMir } : {};
  return {
    name: "parse",
    run(text, { app, sources, diagnostics }) {
      const result = parseMir(text, { file: sources.addFile(app.entry, text) });
      if ("errors" in result) {
        for (const { span, message } of result.errors) diagnostics.error("MT0005", span, message);
        return null;
      }
      const { program, types } = result;
      // The effect analysis reads the tables, so they are checked before it runs.
      if (!isValid(program, types, diagnostics, false)) return null;
      computeEffects(program);
      return isValid(program, types, diagnostics, true) ? { mir: program, types, omitted: [] } : null;
    },
    inputReports: { config: (_, session) => configText(session) },
    dumps,
  };
}

/** Reports what the verifiers of MIR find in a program read from text. */
function isValid(program: MirProgram, types: TypeInterner, diagnostics: Diagnostics, capabilities: boolean): boolean {
  const report = (rule: string, message: string, fn: FnId | null, stmt: string | null): void => {
    const span = fn === null ? NO_SPAN : program.fns.get(fn).origin.span;
    diagnostics.error("MT0005", span, `${message} [${rule}]`, { notes: stmt === null ? [] : [`at ${stmt}`] });
  };
  const errors = verifyMir(program, types, { capabilities }).filter(({ severity }) => severity === "error");
  for (const { rule, message, fn, stmt } of errors) report(rule, message, fn, stmt);
  if (errors.length > 0) return false;
  const broken = capabilities && program.phase === "owned" ? verifyOwned(program, types) : [];
  for (const { rule, message, fn, stmt } of broken) report(rule, message, fn, stmt);
  return broken.length === 0;
}
