// The compiler as a function: one pipeline from a headless entry to Rust, and one from the
// text form of MIR. Every caller that runs more than one stage of the compiler goes through
// this file: the command line, the conformance runners and the test kits.

import type { MirPhase } from "../mir/nodes.ts";
import { phaseOf } from "../mir/parse.ts";
import type { AppSettings, FrameworkId } from "./app-config.ts";
import type { CompileOptions } from "./options.ts";
import { parentDirectory } from "./paths.ts";
import { Pipeline, type PipelineResult, type PipelineRunOptions, runPipeline } from "./pipeline.ts";
import { Session } from "./session.ts";
import { memorySourceHost, type SourceHost } from "./source-host.ts";
import {
  aliasStage,
  type Checked,
  closuresStage,
  frontendStage,
  instantiateStage,
  lowerStage,
  programStage,
  type SharedProgram,
} from "./stages-front.ts";
import { emitStage, mirStagesFrom, type MirUnit, parseStage, type RustUnit } from "./stages-mir.ts";

/** What the stages that ran made. A field is absent when no stage that makes it ran to its end. */
export type Products = Partial<RustUnit>;

export interface Compilation {
  /** Has the diagnostics and the source files. */
  readonly session: Session;
  /** Empty when the program has an error or a stage met a CompilerBug. */
  readonly products: Products;
  /** How the run ended, the dumps the options asked for and the time of each stage. */
  readonly result: PipelineResult<RustUnit, Products>;
}

export interface CompileInput {
  /** The absolute path of a module without a view, whose exports the host calls. */
  readonly entry: string;
  /** The absolute directory that embedded files are relative to. Default: the directory of the entry. */
  readonly rootDir?: string;
  readonly host: SourceHost;
  /** `options.stopAfter` is one of STAGES and `options.emit` lists names of DUMPS. */
  readonly options?: Partial<CompileOptions>;
  /** The framework whose standard library the program imports. Default: `solid`. */
  readonly framework?: FrameworkId;
  /** The rest of the configuration of the application. */
  readonly app?: AppSettings;
  /** A TypeScript program that contains the entry, for a caller that compiles several entries. */
  readonly shared?: SharedProgram;
}

export interface CompileMirInput {
  /** A program of any phase. Its first line states the phase, which decides the first stage. */
  readonly text: string;
  /** The absolute path that positions name. Its directory is what embedded files are relative to. Default: `/program.mir`. */
  readonly path?: string;
  readonly options?: Partial<CompileOptions>;
  readonly app?: AppSettings;
}

const HEADLESS = toRust(
  Pipeline.of(programStage).pipe(frontendStage).pipe(instantiateStage).pipe(closuresStage).pipe(aliasStage).pipe(lowerStage),
  "built",
);

/** The stages of a headless entry, in order. */
export const STAGES: readonly string[] = HEADLESS.stages;
/** The dumps of a headless entry, in the order of the stages that make them. */
export const DUMPS: readonly string[] = HEADLESS.dumps;

/**
 * Compiles a headless entry. Errors of the program and a CompilerBug are diagnostics of the
 * session; an exception of another kind propagates.
 */
export function compile(input: CompileInput, run: PipelineRunOptions = {}): Compilation {
  const { entry, rootDir = parentDirectory(entry), host, options = {}, framework = "solid", app = {}, shared = null } = input;
  const session = new Session({
    app: { ...app, rootDir, entry, entryKind: "headless", framework },
    host,
    options,
    ...(shared === null ? {} : { sources: shared.session.sources }),
  });
  return compilation(session, runPipeline(HEADLESS, { shared }, session, run));
}

/** Runs the stages behind the phase of a program in the text form of MIR. The first stage is `parse`. */
export function compileMir({ text, path = "/program.mir", options = {}, app = {} }: CompileMirInput, run: PipelineRunOptions = {}): Compilation {
  const session = new Session({
    app: { ...app, rootDir: parentDirectory(path), entry: path, entryKind: "mir", framework: "solid" },
    host: memorySourceHost({ [path]: text }),
    options,
  });
  // A text without a readable first line stops in `parse`, which reports it.
  const phase = phaseOf(text) ?? "built";
  return compilation(session, runPipeline(toRust(Pipeline.of(parseStage(phase)), phase), text, session, run));
}

/** Adds the passes for a program of the phase, and the emitter. */
function toRust<I, S extends Products | Checked>(start: Pipeline<I, MirUnit, S>, phase: MirPhase): Pipeline<I, RustUnit, S | MirUnit | RustUnit> {
  let pipeline: Pipeline<I, MirUnit, S | MirUnit> = start;
  for (const stage of mirStagesFrom(phase)) pipeline = pipeline.pipe(stage);
  return pipeline.pipe(emitStage);
}

function compilation(session: Session, result: PipelineResult<RustUnit, Products>): Compilation {
  const { outcome } = result;
  return { session, result, products: "output" in outcome ? outcome.output : {} };
}
