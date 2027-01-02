// The stages from a TypeScript program to MIR in the phase "built". Every diagnostic about
// the source of a program comes from one of them: the stages after the lowering only
// transform.

import { analyzeAliases } from "../analysis/alias.ts";
import type { AliasFacts } from "../analysis/alias-facts.ts";
import type { ClosureFacts } from "../analysis/closure-facts.ts";
import { analyzeClosures } from "../analysis/closures.ts";
import { type Monomorphic, monomorphise } from "../analysis/instantiate.ts";
import { lowerProgram } from "../frontend/ts/program.ts";
import { TYPES } from "../frontend/ts/tables.ts";
import type { HirProgram } from "../hir/nodes.ts";
import { printProgram as printHir } from "../hir/print.ts";
import { assertHirValid } from "../hir/verify.ts";
import { tryLowerToMir } from "../lower/program.ts";
import { createProgram, TS_PROGRAM, type TsProgram } from "../syntax/program.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Stage } from "./pipeline.ts";
import { configText, omittedExports } from "./reports.ts";
import type { Session } from "./session.ts";
import { dumpMir, type MirUnit } from "./stages-mir.ts";

/** A TypeScript program several sessions compile an entry of. Their SourceMap is that of `session`. */
export interface SharedProgram {
  readonly program: TsProgram;
  /** The session that created the program. TypeScript's diagnostics are reported to it. */
  readonly session: Session;
}

export interface ProgramInput {
  /** A program that contains the entry. Null: the stage creates one. */
  readonly shared: SharedProgram | null;
}

export interface Checked {
  readonly program: TsProgram;
}

export interface Frontend extends Checked {
  /** The program as written, with its type parameters. */
  readonly hir: HirProgram;
  readonly types: TypeInterner;
}

export interface Instantiated extends Frontend {
  readonly mono: Monomorphic;
}

export interface WithClosures extends Instantiated {
  readonly closures: ClosureFacts;
}

export interface WithAliases extends WithClosures {
  readonly alias: AliasFacts;
}

export const programStage: Stage<ProgramInput, Checked> = {
  name: "program",
  run({ shared }, session) {
    if (shared === null) {
      const program = createProgram(session, [session.app.entry]);
      return program.reportTsDiagnostics() ? null : { program };
    }
    const { program } = shared;
    session.provide(TS_PROGRAM, program);
    if (!program.reportTsDiagnostics()) return { program };
    for (const { severity, code, primary, message, ...extra } of shared.session.diagnostics.all()) {
      session.diagnostics.report(severity, code, primary, message, extra);
    }
    return null;
  },
  inputReports: { config: (_, session) => configText(session) },
};

export const frontendStage: Stage<Checked, Frontend> = {
  name: "frontend",
  run({ program }, session) {
    const hir = lowerProgram(session, program, { kind: "headless", file: session.app.entry });
    return hir === null ? null : { program, hir, types: session.table(TYPES) };
  },
  verify: ({ hir, types }) => assertHirValid(hir, types),
  dumps: { hir: ({ hir, types }) => printHir(hir, types) },
};

export const instantiateStage: Stage<Frontend, Instantiated> = {
  name: "instantiate",
  run: (input, { diagnostics }) => ({ ...input, mono: monomorphise(input.hir, input.types, diagnostics) }),
  verify: ({ mono, types }) => assertHirValid(mono.program, types),
  dumps: { "hir-mono": ({ mono, types }) => printHir(mono.program, types) },
};

/**
 * The results of the two analyses are tables of facts about the program. They have no
 * verifier of their own: the verifier of MIR checks what the lowering made of them.
 */
export const closuresStage: Stage<Instantiated, WithClosures> = {
  name: "closures",
  run: (input, { diagnostics }) => ({ ...input, closures: analyzeClosures(input.mono.program, input.types, diagnostics) }),
};

export const aliasStage: Stage<WithClosures, WithAliases> = {
  name: "alias",
  run: (input, { diagnostics }) => ({ ...input, alias: analyzeAliases(input.mono.program, input.types, input.closures, diagnostics) }),
};

/** `tryLowerToMir` ends with the verifier of MIR, so the stage has none of its own. */
export const lowerStage: Stage<WithAliases, MirUnit> = {
  name: "lower",
  run(input, { diagnostics, options }) {
    const mir = tryLowerToMir({ ...input, notes: options.identityNotes === true }, diagnostics);
    return mir === null ? null : { ...input, mir, omitted: omittedExports(input.hir, input.mono.program, mir) };
  },
  dumps: { "mir-built": dumpMir },
};
