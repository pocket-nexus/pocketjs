import { bug, CompilerBug } from "../support/assert.ts";
import { NO_SPAN } from "../support/span.ts";
import type { Session } from "./session.ts";

/** By the name that `options.emit` selects. */
type Printers<O> = Readonly<Record<string, (output: O, session: Session) => string>>;

export interface Stage<I, O> {
  readonly name: string;
  /** Null when the stage reported an error and has no output. */
  run(input: I, session: Session): O | null;
  /** Checks the invariants of the output; throws CompilerBug. Runs when `options.verify` is on. */
  verify?(output: O, session: Session): void;
  /** Printers of the output by dump name, selected by `options.emit`. */
  readonly dumps?: Printers<O>;
  /**
   * Printers for the author of the program, of what is known before the stage runs. They are
   * there whatever the stage reports, also when it has no output.
   */
  readonly inputReports?: Printers<I>;
  /**
   * Printers for the author of the program, selected as the dumps are. They also run when the
   * stage reported an error and has an output, so a report can show what led to the error. The
   * output then holds the facts the stage has, and a report reads no other part of it.
   */
  readonly reports?: Printers<O>;
}

export interface StageTiming {
  readonly stage: string;
  /** Duration of `run`, without verification and dumps. */
  readonly milliseconds: number;
}

/** `O` is the output of the last stage, `S` the union of the outputs of all stages. */
export type PipelineOutcome<O, S = O> =
  | { readonly kind: "complete"; readonly output: O }
  /** `after` is absent when the session had errors before the first stage. */
  | { readonly kind: "errors"; readonly after?: string }
  | { readonly kind: "stopAfter"; readonly after: string; readonly output: S }
  | { readonly kind: "bug"; readonly after: string; readonly error: CompilerBug };

export interface PipelineResult<O, S = O> {
  readonly outcome: PipelineOutcome<O, S>;
  readonly timings: readonly StageTiming[];
  /** The name of a dump or report → its text, in the order the stages produced them. */
  readonly dumps: ReadonlyMap<string, string>;
}

export interface PipelineRunOptions {
  /** Monotonic clock in milliseconds. */
  readonly now?: () => number;
}

type Stop<S> = Exclude<PipelineOutcome<never, S>, { readonly kind: "complete" }>;
type Step<O, S> = { readonly kind: "value"; readonly value: O } | { readonly kind: "stop"; readonly stop: Stop<S> };

/**
 * A sequence of stages in which each stage takes the output of the one before it. `S` is the
 * union of the outputs of its stages: what a run that stops early can give.
 */
export class Pipeline<I, O, S = O> {
  readonly stages: readonly string[];
  /** The stage that produces each dump and each report, in the order of the stages. */
  readonly dumpStages: ReadonlyMap<string, string>;
  /** @internal Runs the stages in order; `runPipeline` is the entry point. */
  readonly execute: (input: I, runner: StageRunner) => Step<O, S>;

  private constructor(
    stages: readonly string[],
    dumpStages: readonly (readonly [dump: string, stage: string])[],
    execute: (input: I, runner: StageRunner) => Step<O, S>,
  ) {
    for (const names of [stages, dumpStages.map(([dump]) => dump)]) {
      const repeated = names.find((name, index) => names.indexOf(name) !== index);
      if (repeated !== undefined) bug(`the pipeline declares "${repeated}" twice`);
    }
    this.stages = stages;
    this.dumpStages = new Map(dumpStages);
    this.execute = execute;
  }

  static of<I, O>(stage: Stage<I, O>): Pipeline<I, O> {
    return new Pipeline<I, O, O>([stage.name], dumpsOf(stage), (input, runner) => runner.run(stage, input));
  }

  pipe<P>(stage: Stage<O, P>): Pipeline<I, P, S | P> {
    return new Pipeline<I, P, S | P>(
      [...this.stages, stage.name],
      [...this.dumpStages, ...dumpsOf(stage)],
      (input: I, runner: StageRunner): Step<P, S | P> => {
        const previous = this.execute(input, runner);
        return previous.kind === "stop" ? previous : runner.run(stage, previous.value);
      },
    );
  }

  get dumps(): readonly string[] {
    return [...this.dumpStages.keys()];
  }
}

/**
 * Runs the stages on `input`. The run ends early after a stage that reported an error,
 * after `options.stopAfter`, and at a CompilerBug, which becomes an MT9000 diagnostic.
 * Any other exception propagates.
 */
export function runPipeline<I, O, S>(
  pipeline: Pipeline<I, O, S>,
  input: I,
  session: Session,
  options: PipelineRunOptions = {},
): PipelineResult<O, S> {
  checkNames(pipeline, session);
  const last = pipeline.stages[pipeline.stages.length - 1];
  const runner = new StageRunner(session, options.now ?? (() => performance.now()), last);
  const finish = (outcome: PipelineOutcome<O, S>): PipelineResult<O, S> => ({
    outcome,
    timings: runner.timings,
    dumps: runner.dumps,
  });
  if (session.diagnostics.hasErrors) return finish({ kind: "errors" });
  const step = pipeline.execute(input, runner);
  return finish(step.kind === "stop" ? step.stop : { kind: "complete", output: step.value });
}

class StageRunner {
  readonly timings: StageTiming[] = [];
  readonly dumps = new Map<string, string>();
  private readonly session: Session;
  private readonly now: () => number;
  private readonly last: string | undefined;

  constructor(session: Session, now: () => number, last: string | undefined) {
    this.session = session;
    this.now = now;
    this.last = last;
  }

  run<I, O>(stage: Stage<I, O>, input: I): Step<O, O> {
    const { session } = this;
    try {
      this.print(stage.inputReports, input);
      const value = this.timed(stage, input);
      if (value !== null) this.print(stage.reports, value);
      // The output of a failed stage contains error nodes: it is neither verified nor dumped.
      if (session.diagnostics.hasErrors) return stopWith({ kind: "errors", after: stage.name });
      if (value === null) return bug(`the stage "${stage.name}" gave no output and reported no error`);
      // The dump of an output the verifier rejects is kept: it shows what is wrong.
      this.print(stage.dumps, value);
      if (session.options.verify) stage.verify?.(value, session);
      if (session.options.stopAfter === stage.name && stage.name !== this.last) {
        return stopWith({ kind: "stopAfter", after: stage.name, output: value });
      }
      return { kind: "value", value };
    } catch (error) {
      if (!(error instanceof CompilerBug)) throw error;
      error.pass ??= stage.name;
      reportBug(error, stage.name, session);
      return stopWith({ kind: "bug", after: stage.name, error });
    }
  }

  private print<O>(printers: Printers<O> = {}, output: O): void {
    for (const [name, print] of Object.entries(printers)) {
      if (this.session.options.emit?.includes(name) === true) this.dumps.set(name, print(output, this.session));
    }
  }

  private timed<I, O>(stage: Stage<I, O>, input: I): O | null {
    const start = this.now();
    try {
      return stage.run(input, this.session);
    } finally {
      this.timings.push({ stage: stage.name, milliseconds: this.now() - start });
    }
  }
}

function stopWith<S>(stop: Stop<S>): { readonly kind: "stop"; readonly stop: Stop<S> } {
  return { kind: "stop", stop };
}

function reportBug(error: CompilerBug, stage: string, session: Session): void {
  const notes: string[] = [];
  if (error.pass !== undefined && error.pass !== stage) notes.push(`in pass ${error.pass}`);
  if (error.detail !== undefined) notes.push(error.detail);
  session.diagnostics.error("MT9000", NO_SPAN, `internal compiler error in stage ${stage}: ${error.message}`, { notes });
}

/** In the order they are printed. */
function dumpsOf<I, O>({ name, inputReports = {}, reports = {}, dumps = {} }: Stage<I, O>): (readonly [dump: string, stage: string])[] {
  return [...Object.keys(inputReports), ...Object.keys(reports), ...Object.keys(dumps)].map((dump) => [dump, name] as const);
}

/** A requested dump that the run cannot produce is an error, so that no caller waits for it. */
function checkNames<I, O, S>({ stages, dumpStages, dumps }: Pipeline<I, O, S>, { options, diagnostics }: Session): void {
  const { stopAfter, emit = [] } = options;
  const last = stopAfter === undefined ? stages.length - 1 : stages.indexOf(stopAfter);
  if (last < 0) {
    diagnostics.error("MT0004", NO_SPAN, `stopAfter names an unknown stage "${stopAfter}"`, { notes: [`stages: ${stages.join(", ")}`] });
  }
  for (const name of emit) {
    const stage = dumpStages.get(name);
    if (stage === undefined) {
      diagnostics.error("MT0004", NO_SPAN, `emit names an unknown dump "${name}"`, { notes: [`dumps: ${dumps.join(", ")}`] });
    } else if (last >= 0 && stages.indexOf(stage) > last) {
      diagnostics.error("MT0004", NO_SPAN, `the dump "${name}" is made in the stage "${stage}", and the run stops after "${stopAfter}"`);
    }
  }
}
