// What one program shows about the compiler.

import { renderDiagnostic } from "../../support/diag.ts";
import type { DiagCode } from "../../support/codes.ts";
import { type ForceSet, forceText } from "../../driver/force.ts";
import { unreachable } from "../../support/assert.ts";
import type { Batch } from "./batch.ts";
import { type GuestOutcome, MOST_TICKS, runGuest } from "./guest-script.ts";
import { FEW_STEPS, type InterpOutcome, MOST_STEPS, runInterp } from "./interp-run.ts";
import type { Job } from "./job.ts";
import { toOwned } from "./stages.ts";

/** How far a program is taken. Each stage includes the ones before it. */
export type Stage = "built" | "owned" | "native";

/** The ways in which a program shows a defect. */
export type DefectClass =
  /** Accepted, and a runner gives other values than JavaScript. */
  | "different"
  /** Only one of the two runs traps. */
  | "trap"
  /** A stage of the compiler or the interpreter broke an invariant. */
  | "crash"
  /** The compiler gives no answer within the time limit. */
  | "hang"
  /** Accepted with the choices of the compiler, and rejected with forced forms. */
  | "rejected";

export type Verdict =
  /** All runs agree. `trapped`: they agree on the trap that ends the program. */
  | { readonly kind: "equal"; readonly trapped: boolean }
  | { readonly kind: "rejected"; readonly code: DiagCode; readonly message: string; readonly rendered: string }
  /** The program is outside of the language or too large, so its runs are not compared. */
  | { readonly kind: "excluded"; readonly reason: string }
  /** A defect of the generator. */
  | { readonly kind: "ill-typed"; readonly errors: readonly string[] }
  /** `force`: the forced forms, as the command line takes them, when the program has no defect without them. */
  | { readonly kind: "defect"; readonly class: DefectClass; readonly stage: Stage; readonly detail: string; readonly force?: string };

/** Judges the program at the position `i` of the batch. `stage`: "native" is judged as "owned" here; `native-batch.ts` has the rest. */
export function judge(batch: Batch, i: number, job: Job, stage: Stage, force: ForceSet = new Set()): Verdict {
  const compiled = batch.compile(i, force);
  switch (compiled.kind) {
    case "ill-typed":
      return compiled;
    case "crashed":
      return { kind: "defect", class: "crash", stage: "built", detail: describeError(compiled.error) };
    case "rejected": {
      const [first] = compiled.diagnostics;
      if (first === undefined) return { kind: "defect", class: "crash", stage: "built", detail: "rejected without a diagnostic" };
      return { kind: "rejected", code: first.code, message: first.message, rendered: renderDiagnostic(first, batch.sources) };
    }
    case "accepted":
      break;
  }
  const guest = runGuest(job);
  const { mir, types } = compiled.built.unit;
  const steps = guest.kind === "excluded" ? FEW_STEPS : MOST_STEPS;
  const built = compare(guest, runInterp(mir, types, job.cases, steps), job, "built");
  if (built.kind !== "equal" || stage === "built") return built;
  try {
    toOwned(compiled.built);
  } catch (error) {
    return { kind: "defect", class: "crash", stage: "owned", detail: describeError(error) };
  }
  return compare(guest, runInterp(mir, types, job.cases, steps), job, "owned");
}

/** Whether there are values that a further run can be compared with. */
export function isCompared(verdict: Verdict): boolean {
  return verdict.kind === "equal" || verdict.kind === "excluded";
}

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

/** Compares a run of the compiled program with the guest's. */
function compare(guest: GuestOutcome, actual: InterpOutcome, job: Job, stage: Stage): Verdict {
  if (actual.kind === "crashed") return { kind: "defect", class: "crash", stage, detail: describeError(actual.error) };
  if (guest.kind === "excluded") {
    // An object that contains itself has no end on the guest. A compiled program that ends
    // has made a copy of it, unless the guest only ran out of its budget.
    const endless = actual.kind === "observed" && !actual.isTrap && (guest.reason === "cycle" || guest.reason === "no end");
    const again = endless ? runGuest(job, { mostTicks: MOST_TICKS * 50 }) : guest;
    if (again.kind === "excluded") return endless && again.reason !== "too large" ? { kind: "defect", class: "different", stage, detail: `the guest has ${again.reason}; compiled: ${actual.lines.join("\n")}` } : { kind: "excluded", reason: guest.reason };
    return { kind: "excluded", reason: "slow" };
  }
  if (actual.kind === "no end") return { kind: "defect", class: "different", stage, detail: "the compiled program does not end" };
  const verdict = compareLines(guest.lines, actual.lines, actual.message ?? guest.message, stage);
  if (verdict.kind === "equal" || !guest.isTrap) return verdict;
  // `x!` whose value is not used need not trap. The program then has the values of plain JavaScript.
  const plain = runGuest(job, { unchecked: true });
  return plain.kind === "observed" && compareLines(plain.lines, actual.lines, null, stage).kind === "equal" ? { kind: "equal", trapped: plain.isTrap } : verdict;
}

/** Compares the observations of two runs. A run ends with its first trap. */
export function compareLines(expected: readonly string[], actual: readonly string[], message: string | null, stage: Stage): Verdict {
  const at = expected.findIndex((line, i) => line !== actual[i]);
  if (at < 0 && expected.length === actual.length) return { kind: "equal", trapped: isTrap(expected.at(-1)) };
  const [want, got] = at < 0 ? [undefined, actual[expected.length]] : [expected[at], actual[at]];
  const detail = `JavaScript: ${want ?? "(nothing)"}\ncompiled:   ${got ?? "(nothing)"}${message === null ? "" : `\n${message}`}`;
  return { kind: "defect", class: isTrap(want) || isTrap(got) ? "trap" : "different", stage, detail };
}

const isTrap = (line: string | undefined): boolean => line?.startsWith("trap ") ?? false;

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const site = (error.stack ?? "").split("\n").map((line) => line.trim()).find((line) => line.startsWith("at ") && line.includes("/microts/compiler/") && !line.includes("support/assert.ts"));
  return site === undefined ? error.message : `${error.message}\n${site.replace(/\(.*\/microts\/compiler\//, "(microts/compiler/")}`;
}
