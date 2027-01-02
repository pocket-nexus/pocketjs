// Runs a generated program as JavaScript in this process, in the form of `guest-form.ts`:
// its functions stop a program that leaves the language (an array with a hole) or has no
// end, and trap where native code is documented to trap and JavaScript goes on.

import { fileURLToPath } from "node:url";
import { PASSED_PER_STEP } from "../../mir/interp-steps.ts";
import { canon, CanonError } from "../canon.ts";
import { formatObservation } from "../observation.ts";
import type { Job } from "./job.ts";

/** Why a program is not one the runners are compared on. */
export type Exclusion =
  /** The run does not end within its limits, or takes all memory or the whole stack. */
  | "no end"
  | "hole"
  /** A result contains itself. */
  | "cycle"
  /** A result has a value without a canonical text, such as a function. */
  | "no text";

class Excluded extends Error {
  override readonly name = "Excluded";

  constructor(readonly reason: Exclusion) {
    super(reason);
  }
}

/**
 * A run ends with the first function that traps: what stands behind it is not run, here and
 * in every other runner, so `cases` is what the others call.
 */
export type GuestOutcome = {
  /**
   * Operations that ran, and elements and code units that were made. The steps of the
   * interpreter (mir/interp-steps.ts) count the same, in the statements of the compiler.
   */
  readonly ticks: number;
  /** The most calls that were active at a time. */
  readonly depth: number;
  /** The case functions that were called, the one that ended the run included. Empty: the module did not initialise. */
  readonly cases: readonly string[];
} & (
  | { readonly kind: "observed"; readonly lines: readonly string[]; readonly isTrap: boolean; readonly message: string | null }
  | { readonly kind: "excluded"; readonly reason: Exclusion }
);

/** Runs of loop and function bodies. A program with an end that is worth a comparison has fewer. */
const MOST_BODIES = 250_000;
/** The interpreter takes some seconds for a run with this many. */
const MOST_TICKS = 4_000_000;

/** The implementation of the standard library on the guest. Its types are those of the framework and are not checked here. */
const std: unknown = require(fileURLToPath(new URL("../../../../framework/src/std-microts.ts", import.meta.url)));

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** Throws a SyntaxError for a script that does not parse, which is a defect of the generator or a program that imports values. */
export function runGuest({ guest, cases }: Pick<Job, "guest" | "cases">): GuestOutcome {
  const script = transpiler.transformSync(guest);
  const lines: string[] = [];
  const called: string[] = [];
  const running = (): string => called.at(-1) ?? "init";
  const { measure, functions: helpers } = createRuntime();
  const log = (...args: readonly unknown[]): void => void lines.push(formatObservation({ kind: "log", fn: running(), text: args.map(String).join(" ") }));
  try {
    const load: unknown = new Function(...Object.keys(helpers), "console", `"use strict";\n${script}\nreturn [${cases.join(", ")}];`);
    const functions: unknown = typeof load === "function" ? load(...Object.values(helpers), { log }) : null;
    if (!Array.isArray(functions)) throw new Error("the script gives no functions");
    for (const [i, fn] of functions.entries()) {
      called.push(cases[i] ?? "");
      const result: unknown = typeof fn === "function" ? fn() : undefined;
      lines.push(formatObservation({ kind: "result", fn: running(), text: canon(result) }));
    }
    return { kind: "observed", lines, isTrap: false, message: null, ...measure(), cases: called };
  } catch (error) {
    if (error instanceof SyntaxError) throw error;
    const reason = exclusionOf(error);
    if (reason !== null) return { kind: "excluded", reason, ...measure(), cases: called };
    return { kind: "observed", lines: [...lines, `trap ${running()}`], isTrap: true, message: error instanceof Error ? error.message : String(error), ...measure(), cases: called };
  }
}

/** Null: the error is one that the program throws. */
function exclusionOf(error: unknown): Exclusion | null {
  if (error instanceof Excluded) return error.reason;
  if (error instanceof CanonError) return error.message.startsWith("a reference to an enclosing object") ? "cycle" : "no text";
  // The texts of the engine for a full stack and for a request of memory that fails.
  const isExhausted = error instanceof RangeError && (error.message.startsWith("Maximum call stack size exceeded") || error.message.startsWith("Out of memory"));
  return isExhausted ? "no end" : null;
}

function createRuntime() {
  let bodies = 0;
  let ticks = 0;
  let active = 0;
  let depth = 0;
  const spend = (count: number): void => {
    ticks += count;
    if (ticks > MOST_TICKS) throw new Excluded("no end");
  };
  const tick = (count: number): void => {
    if (++bodies > MOST_BODIES) throw new Excluded("no end");
    spend(count);
  };
  const some = <T>(value: T): T => {
    if (value === undefined || value === null) throw new Error("the value is absent");
    return value;
  };
  const passed = <T>(value: T): T => {
    if (Array.isArray(value)) spend(value.length / PASSED_PER_STEP);
    return value;
  };
  const functions = {
    $std: std,
    $tick: tick,
    $enter(count: number): void {
      tick(count);
      depth = Math.max(depth, ++active);
    },
    $leave<T>(value: T): T {
      active--;
      return value;
    },
    $made<T>(value: T): T {
      if (typeof value === "string") spend(value.length);
      else if (Array.isArray(value)) {
        // The compiler makes some of these arrays by one `push` for each element, and a push goes through the elements before it.
        spend(value.length + value.length ** 2 / (2 * PASSED_PER_STEP));
        for (let i = 0; i < value.length; i++) if (!(i in value)) throw new Excluded("hole");
      }
      return value;
    },
    $passed: passed,
    $some: some,
    $at<K extends PropertyKey, T>(object: Record<K, T>, key: K, isAsserted = false): { v: T } {
      return {
        get v() {
          const value = object[key];
          return isAsserted ? some(value) : value;
        },
        set v(value) {
          if (Array.isArray(object) && typeof key === "number" && (key < 0 || key > object.length)) throw new Error("the index is outside the array");
          passed(object);
          object[key] = value;
        },
      };
    },
  };
  return { functions, measure: () => ({ ticks: Math.ceil(ticks), depth }) };
}
