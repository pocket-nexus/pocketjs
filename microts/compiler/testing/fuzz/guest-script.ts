// Runs a generated program as JavaScript in this process. The guest form of a program calls
// five functions that the source form has as syntax: they stop a program that leaves the
// language (an array with a hole), that does not end or grows without bound, and they trap
// where native code is documented to trap and JavaScript goes on.

import { canon, CanonError } from "../canon.ts";
import { formatObservation } from "../observation.ts";
import type { Job } from "./job.ts";

/** The program is not one the runners are compared on. */
export class Excluded extends Error {
  override readonly name = "Excluded";

  constructor(readonly reason: "no end" | "too large" | "hole" | "cycle") {
    super(reason);
  }
}

export type GuestOutcome =
  /** One line per result, log and trap. The functions after a trap run with the state it left, so the lines end with the first trap. */
  | { readonly kind: "observed"; readonly lines: readonly string[]; readonly isTrap: boolean; readonly message: string | null }
  | { readonly kind: "excluded"; readonly reason: Excluded["reason"] };

const MOST_LENGTH = 400;
/** Runs of loop and function bodies. */
export const MOST_TICKS = 20_000;

const transpiler = new Bun.Transpiler({ loader: "ts" });

export interface GuestMode {
  readonly mostTicks?: number;
  /** `x!` has no effect, as in JavaScript. */
  readonly unchecked?: boolean;
}

export function runGuest({ guest, cases }: Job, { mostTicks = MOST_TICKS, unchecked = false }: GuestMode = {}): GuestOutcome {
  const names = cases.join(", ");
  const script = transpiler.transformSync(guest);
  const lines: string[] = [];
  let running = "init";
  const runtime = createRuntime(mostTicks, unchecked);
  const log = (...args: readonly unknown[]): void => void lines.push(formatObservation({ kind: "log", fn: running, text: args.map(String).join(" ") }));
  try {
    const load: unknown = new Function("$tick", "$some", "$set", "$dense", "console", `"use strict";\n${script}\nreturn [${names}];`);
    const functions: unknown = typeof load === "function" ? load(runtime.tick, runtime.some, runtime.set, runtime.dense, { log }) : null;
    if (!Array.isArray(functions)) throw new Error("the script gives no functions");
    for (const [i, fn] of functions.entries()) {
      running = cases[i] ?? "";
      const result: unknown = typeof fn === "function" ? fn() : undefined;
      lines.push(formatObservation({ kind: "result", fn: running, text: canon(result) }));
    }
    return { kind: "observed", lines, isTrap: false, message: null };
  } catch (error) {
    if (error instanceof Excluded) return { kind: "excluded", reason: error.reason };
    if (error instanceof CanonError) return { kind: "excluded", reason: "cycle" };
    if (error instanceof RangeError && error.message.includes("call stack")) return { kind: "excluded", reason: "no end" };
    // A script that does not parse is a defect of the generator.
    if (error instanceof SyntaxError) throw error;
    return { kind: "observed", lines: [...lines, `trap ${running}`], isTrap: true, message: error instanceof Error ? error.message : String(error) };
  }
}

function createRuntime(mostTicks: number, unchecked: boolean) {
  let ticks = 0;
  const dense = <T>(array: T[]): T[] => {
    if (array.length > MOST_LENGTH) throw new Excluded("too large");
    for (let i = 0; i < array.length; i++) if (!(i in array)) throw new Excluded("hole");
    return array;
  };
  return {
    dense,
    tick(): void {
      if (++ticks > mostTicks) throw new Excluded("no end");
    },
    some<T>(value: T): T {
      if (value === undefined && !unchecked) throw new Error("the value is absent");
      return value;
    },
    set<T>(array: T[], index: number, value: T): void {
      if (index < 0 || index > array.length) throw new Error("the index is outside the array");
      array[index] = value;
    },
  };
}
