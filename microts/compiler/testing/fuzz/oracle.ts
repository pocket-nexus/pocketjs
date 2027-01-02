// What one program shows about the compiler.

import { renderDiagnostic } from "../../support/diag.ts";
import type { MirProgram } from "../../mir/nodes.ts";
import type { DiagCode } from "../../support/codes.ts";
import { type ForceSet, forceText } from "../../driver/force.ts";
import { unreachable } from "../../support/assert.ts";
import { caseUnit } from "../case-unit.ts";
import type { Batch } from "./batch.ts";
import { describeError } from "./crash.ts";
import { type Exclusion, type GuestOutcome, runGuest } from "./guest-script.ts";
import { type InterpOutcome, isDeep, runInterp, stepsFor } from "./interp-run.ts";
import type { Job } from "./job.ts";
import { runSeeded, type Seeded, seededKind } from "./seeded.ts";
import { type Stage, toOwned, withNotes } from "./stages.ts";

export type { Stage } from "./stages.ts";

/** The ways in which a program shows a defect. */
export type DefectClass =
  /** Accepted, and a runner gives other values than JavaScript. */
  | "different"
  /** Only one of the two runs traps. */
  | "trap"
  /** A stage of the compiler or the interpreter broke an invariant. */
  | "crash"
  /** The stage gives no answer within the time limit. */
  | "hang"
  /** Accepted with the choices of the compiler, and rejected with forced forms. */
  | "rejected";

export type Verdict =
  /** All runs agree. `trapped`: they agree on the trap that ends the program. */
  | { readonly kind: "equal"; readonly trapped: boolean }
  | { readonly kind: "rejected"; readonly code: DiagCode; readonly message: string; readonly rendered: string }
  /**
   * The compiler accepts the program and takes it through every stage, and the runs are not
   * compared: the one on the guest has no end or leaves the language.
   */
  | { readonly kind: "excluded"; readonly reason: Exclusion | typeof DEEP }
  /** A defect of the generator. */
  | { readonly kind: "ill-typed"; readonly errors: readonly string[] }
  | {
      readonly kind: "defect";
      readonly class: DefectClass;
      readonly stage: Stage;
      readonly detail: string;
      /** What tells the defect from the others of its class and stage, without a word of the program. Absent: nothing does. */
      readonly cause?: string;
      /** The forced forms, as the command line takes them, when the program has no defect without them. */
      readonly force?: string;
    };

/** The run has an end on the guest and needs more nested calls than another runner has. */
export const DEEP = "deep recursion";

/** What a judgement is doing: running the program on the guest, or in a stage. */
export type Activity = "guest" | Stage;

export interface JudgeHooks {
  /** Is called before each activity starts. The type check belongs to "built". */
  readonly enter?: (activity: Activity) => void;
  readonly seeded?: Seeded | null;
  /** An earlier run on the guest did not come to its end. */
  readonly isEndless?: boolean;
}

const ENDLESS: GuestOutcome = { kind: "excluded", reason: "no end", ticks: 0, depth: 0, cases: [] };

/**
 * Judges the program at the position `i` of the batch. The guest runs first: it decides which
 * case functions the other runs call. A program without an end is compiled and not run. The
 * stage "native" ends with the emitter here; `native-batch.ts` has the build and the native run.
 */
export function judge(batch: Batch, i: number, job: Job, stage: Stage, force: ForceSet = new Set(), { enter = () => {}, seeded = null, isEndless = false }: JudgeHooks = {}): Verdict {
  enter("built");
  const errors = batch.errorsOf(i);
  if (errors.length > 0) return { kind: "ill-typed", errors };
  if (!isEndless) enter("guest");
  let guest: GuestOutcome;
  try {
    guest = isEndless ? ENDLESS : runGuest(job);
  } catch (error) {
    return { kind: "ill-typed", errors: [`the script of the guest does not parse: ${describeError(error).detail}`] };
  }

  /** What the other runs call. The result of the last function has no text in any run. */
  const shown = guest.kind === "excluded" && guest.reason === "no text" ? guest.cases.slice(0, -1) : guest.cases;
  const crashed = (at: Stage, error: unknown): Verdict => ({ kind: "defect", class: "crash", stage: at, ...describeError(error) });
  /** Runs the program in its present phase. */
  const interpret = (at: Stage, mir: MirProgram): Verdict => {
    if (guest.kind === "excluded" && guest.reason === "no end") return { kind: "excluded", reason: "no end" };
    const outcome = runInterp(mir, types, shown, stepsFor(guest.ticks));
    const isSeeded = outcome.kind === "observed" && seededKind(seeded, at, job.source) === "different";
    return compare(guest, isSeeded ? { ...outcome, lines: outcome.lines.map((line) => `${line} seeded`) } : outcome, at);
  };

  enter("built");
  try {
    runSeeded(seeded, "built", job.source);
  } catch (error) {
    return crashed("built", error);
  }
  const compiled = batch.compile(i, force);
  switch (compiled.kind) {
    case "ill-typed":
      return compiled;
    case "crashed":
      return crashed("built", compiled.error);
    case "rejected": {
      // A warning can stand before the error.
      const first = compiled.diagnostics.find(({ severity }) => severity === "error");
      if (first === undefined) return crashed("built", "rejected without an error");
      return { kind: "rejected", code: first.code, message: first.message, rendered: renderDiagnostic(first, batch.sources) };
    }
    case "accepted":
      break;
    default:
      return unreachable(compiled, "compilation");
  }
  const { unit, session } = compiled.built;
  const { mir, types } = unit;
  let noted: MirProgram;
  try {
    noted = withNotes(compiled.built);
  } catch (error) {
    return crashed("built", error);
  }
  const built = interpret("built", noted);
  if (built.kind === "defect" || stage === "built") return built;

  enter("owned");
  try {
    runSeeded(seeded, "owned", job.source);
    toOwned(compiled.built);
  } catch (error) {
    return crashed("owned", error);
  }
  const owned = interpret("owned", mir);
  if (owned.kind === "defect" || stage === "owned") return owned;

  enter("native");
  try {
    runSeeded(seeded, "native", job.source);
    caseUnit(unit, session, { name: "program", functions: shown, probes: [] });
  } catch (error) {
    return crashed("native", error);
  }
  return owned;
}

/** Whether the compiler accepts the program and shows no defect, so that a later stage or forced forms can be judged. */
export const isSound = (verdict: Verdict | undefined): verdict is Extract<Verdict, { readonly kind: "equal" | "excluded" }> => verdict?.kind === "equal" || verdict?.kind === "excluded";

/** The verdict on a program that was compiled again with forced forms. `plain` is the one without them. */
export function withForced(plain: Verdict, forced: Verdict, force: ForceSet): Verdict {
  switch (forced.kind) {
    case "equal":
    case "excluded":
    case "ill-typed":
      return plain;
    case "rejected":
      return { kind: "defect", class: "rejected", stage: "built", detail: `${forced.code} ${forced.message}\n\n${forced.rendered}`, force: forceText(force) };
    case "defect":
      return { ...forced, force: forceText(force) };
    default:
      return unreachable(forced, "verdict");
  }
}

/** A compiled program that runs on where the guest has ended. */
export const noEnd = (stage: Stage, detail: string): Verdict => ({ kind: "defect", class: "different", stage, detail: `the compiled program does not end: ${detail}`, cause: "no end" });

/** Compares a run of the compiled program with the guest's. */
function compare(guest: GuestOutcome, actual: InterpOutcome, stage: Stage): Verdict {
  if (actual.kind === "crashed") return { kind: "defect", class: "crash", stage, ...describeError(actual.error) };
  if (guest.kind === "excluded") {
    // An object that contains itself has no text. A compiled program that gives one has made a copy of the object.
    const isCopied = guest.reason === "cycle" && actual.kind === "observed" && !actual.isTrap;
    if (!isCopied) return { kind: "excluded", reason: guest.reason };
    return { kind: "defect", class: "different", stage, detail: `JavaScript: a result that contains itself\ncompiled:   ${actual.lines.join("\n")}`, cause: "cycle" };
  }
  if (actual.kind === "no end") {
    if (actual.limit === "depth" && isDeep(guest.depth)) return { kind: "excluded", reason: DEEP };
    return noEnd(stage, actual.limit === "depth" ? `more nested calls than the ${guest.depth} of the guest` : `more steps than the ${guest.ticks} operations of the guest need`);
  }
  return compareRun(guest, actual.lines, actual.message, stage);
}

/**
 * Compares the observations of a compiled program, up to its first trap, with those of the
 * guest. The compiler checks each `x!` whether or not the value is used, as the form of the
 * guest does, so a trap of one run is a trap of the other.
 */
export function compareRun(guest: Extract<GuestOutcome, { readonly kind: "observed" }>, lines: readonly string[], message: string | null, stage: Stage): Verdict {
  return compareLines(guest.lines, lines, message ?? guest.message, stage);
}

/** Compares the observations of two runs. A run ends with its first trap. `message`: that of the trap. */
export function compareLines(expected: readonly string[], actual: readonly string[], message: string | null, stage: Stage): Verdict {
  const at = expected.findIndex((line, i) => line !== actual[i]);
  if (at < 0 && expected.length === actual.length) return { kind: "equal", trapped: isTrap(expected.at(-1)) };
  const [want, got] = at < 0 ? [undefined, actual[expected.length]] : [expected[at], actual[at]];
  const detail = `JavaScript: ${want ?? "(nothing)"}\ncompiled:   ${got ?? "(nothing)"}${message === null ? "" : `\n${message}`}`;
  if (isTrap(got)) return { kind: "defect", class: "trap", stage, detail, cause: `the compiled program traps${message === null ? "" : `, ${message.split(":")[0]}`}` };
  if (isTrap(want)) return { kind: "defect", class: "trap", stage, detail, cause: "the compiled program does not trap" };
  return { kind: "defect", class: "different", stage, detail };
}

export const isTrap = (line: string | undefined): boolean => line?.startsWith("trap ") ?? false;

