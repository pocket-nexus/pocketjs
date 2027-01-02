// What a run over many programs has to look like to say something about the compiler. A
// program that the compiler refuses wrongly is no defect by itself: nothing tells it from one
// that it refuses by its rules.

import type { DiagCode } from "../../support/codes.ts";
import type { Verdict } from "./oracle.ts";

/** The diagnostics a generated program can get. The generator writes nothing that another rule refuses. */
const EXPECTED: ReadonlySet<DiagCode> = new Set<DiagCode>(["MT7010", "MT7030", "MT7031", "MT7032", "MT7033"]);

/** The least share of the programs that the compiler accepts, in percent. */
export const LEAST_ACCEPTED = 25;
/** A run with fewer programs says nothing about the share. */
const LEAST_COUNT = 100;

/** Why a run does not show that the compiler is right. */
export function doubtsOf(verdicts: readonly Verdict[]): readonly string[] {
  const doubts: string[] = [];
  const illTyped = verdicts.filter(({ kind }) => kind === "ill-typed").length;
  if (illTyped > 0) doubts.push(`${illTyped} programs are ill-typed, which is a defect of the generator`);
  const refused = new Map<DiagCode, number>();
  for (const verdict of verdicts) if (verdict.kind === "rejected" && !EXPECTED.has(verdict.code)) refused.set(verdict.code, (refused.get(verdict.code) ?? 0) + 1);
  for (const [code, count] of refused) doubts.push(`${count} programs are rejected with ${code}, which no generated program should get`);
  const accepted = verdicts.filter(({ kind }) => kind !== "rejected" && kind !== "ill-typed").length;
  const share = Math.floor((100 * accepted) / verdicts.length);
  if (verdicts.length >= LEAST_COUNT && share < LEAST_ACCEPTED) doubts.push(`the compiler accepts ${share}% of the programs, less than ${LEAST_ACCEPTED}%`);
  return doubts;
}
