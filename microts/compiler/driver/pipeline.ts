import { bug, CompilerBug } from "../support/assert.ts";
import { NO_SPAN } from "../support/span.ts";
import type { Session } from "./session.ts";

export interface Stage<I, O> {
  readonly name: string;
  run(input: I, session: Session): O;
  /** Checks the invariants of the output; throws CompilerBug. Runs when `options.verify` is on. */
  verify?(output: O, session: Session): void;
  /** Printers of the output by dump name, selected by `options.emit`. */
  readonly dumps?: Readonly<Record<string, (output: O, session: Session) => string>>;
}

export interface StageTiming {
  readonly stage: string;
  /** Duration of `run`, without verification and dumps. */
  readonly milliseconds: number;
}

export type PipelineOutcome<O> =
  | { readonly kind: "complete"; readonly output: O }
  /** `after` is absent when the session had errors before the first stage. */
  | { readonly kind: "errors"; readonly after?: string }
  | { readonly kind: "stopAfter"; readonly after: string }
  | { readonly kind: "bug"; readonly after: string; readonly error: CompilerBug };

export interface PipelineResult<O> {
  readonly outcome: PipelineOutcome<O>;
  readonly timings: readonly StageTiming[];
  /** Dump name → text, in the order the stages produced them. */
  readonly dumps: ReadonlyMap<string, string>;
}

export interface PipelineRunOptions {
  /** Monotonic clock in milliseconds. */
  readonly now?: () => number;
}

type Stop = Exclude<PipelineOutcome<never>, { readonly kind: "complete" }>;
type Step<O> = { readonly kind: "value"; readonly value: O } | { readonly kind: "stop"; readonly stop: Stop };

/** A sequence of stages in which each stage takes the output of the one before it. */
export class Pipeline<I, O> {
  readonly stages: readonly string[];
  readonly dumps: readonly string[];
  /** @internal Runs the stages in order; `runPipeline` is the entry point. */
  readonly execute: (input: I, runner: StageRunner) => Step<O>;

  private constructor(
    stages: readonly string[],
    dumps: readonly string[],
    execute: (input: I, runner: StageRunner) => Step<O>,
  ) {
    for (const names of [stages, dumps]) {
      const repeated = names.find((name, index) => names.indexOf(name) !== index);
      if (repeated !== undefined) bug(`the pipeline declares "${repeated}" twice`);
    }
    this.stages = stages;
    this.dumps = dumps;
    this.execute = execute;
  }

  static of<I, O>(stage: Stage<I, O>): Pipeline<I, O> {
    return new Pipeline([stage.name], dumpNames(stage), (input, runner) => runner.run(stage, input));
  }

  pipe<P>(stage: Stage<O, P>): Pipeline<I, P> {
    return new Pipeline(
      [...this.stages, stage.name],
      [...this.dumps, ...dumpNames(stage)],
      (input: I, runner: StageRunner): Step<P> => {
        const previous = this.execute(input, runner);
        return previous.kind === "stop" ? previous : runner.run(stage, previous.value);
      },
    );
  }
}

/**
 * Runs the stages on `input`. The run ends early after a stage that reported an error,
 * after `options.stopAfter`, and at a CompilerBug, which becomes an MT9000 diagnostic.
 * Any other exception propagates.
 */
export function runPipeline<I, O>(
  pipeline: Pipeline<I, O>,
  input: I,
  session: Session,
  options: PipelineRunOptions = {},
): PipelineResult<O> {
  checkNames(pipeline, session);
  const last = pipeline.stages[pipeline.stages.length - 1];
  const runner = new StageRunner(session, options.now ?? (() => performance.now()), last);
  const finish = (outcome: PipelineOutcome<O>): PipelineResult<O> => ({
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

  run<I, O>(stage: Stage<I, O>, input: I): Step<O> {
    const { session } = this;
    try {
      const value = this.timed(stage, input);
      // The output of a failed stage contains error nodes: it is neither verified nor printed.
      if (session.diagnostics.hasErrors) return stopWith({ kind: "errors", after: stage.name });
      if (session.options.verify) stage.verify?.(value, session);
      for (const [name, print] of Object.entries(stage.dumps ?? {})) {
        if (session.options.emit?.includes(name) === true) this.dumps.set(name, print(value, session));
      }
      if (session.options.stopAfter === stage.name && stage.name !== this.last) {
        return stopWith({ kind: "stopAfter", after: stage.name });
      }
      return { kind: "value", value };
    } catch (error) {
      if (!(error instanceof CompilerBug)) throw error;
      error.pass ??= stage.name;
      reportBug(error, stage.name, session);
      return stopWith({ kind: "bug", after: stage.name, error });
    }
  }

  private timed<I, O>(stage: Stage<I, O>, input: I): O {
    const start = this.now();
    try {
      return stage.run(input, this.session);
    } finally {
      this.timings.push({ stage: stage.name, milliseconds: this.now() - start });
    }
  }
}

function stopWith(stop: Stop): { readonly kind: "stop"; readonly stop: Stop } {
  return { kind: "stop", stop };
}

function reportBug(error: CompilerBug, stage: string, session: Session): void {
  const notes: string[] = [];
  if (error.pass !== undefined && error.pass !== stage) notes.push(`in pass ${error.pass}`);
  if (error.detail !== undefined) notes.push(error.detail);
  session.diagnostics.error("MT9000", NO_SPAN, `internal compiler error in stage ${stage}: ${error.message}`, { notes });
}

function dumpNames<I, O>(stage: Stage<I, O>): string[] {
  return Object.keys(stage.dumps ?? {});
}

function checkNames<I, O>(pipeline: Pipeline<I, O>, session: Session): void {
  const { stopAfter, emit = [] } = session.options;
  if (stopAfter !== undefined && !pipeline.stages.includes(stopAfter)) {
    session.diagnostics.error("MT0004", NO_SPAN, `stopAfter names an unknown stage "${stopAfter}"`, {
      notes: [`stages: ${pipeline.stages.join(", ")}`],
    });
  }
  for (const name of emit) {
    if (pipeline.dumps.includes(name)) continue;
    session.diagnostics.error("MT0004", NO_SPAN, `emit names an unknown dump "${name}"`, {
      notes: [`dumps: ${pipeline.dumps.join(", ")}`],
    });
  }
}
