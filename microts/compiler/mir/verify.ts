/**
 * The MIR verifier. It checks a program of any phase against the invariants of nodes.ts
 * and never changes it. A violation is a defect of the pass that produced the program,
 * not of the source.
 *
 * The rules are in MIR_RULES (verify-report.ts). The checks run in stages, and a stage
 * is skipped when an earlier one found what makes its answers meaningless: nothing runs
 * past a node at two positions, an entry with a wrong id or a dangling id, and a function
 * whose places are ill-typed has no typing.
 *
 * Of the phase "owned" these checks cover the structure: operand modes exist, no place
 * contains a downcast, every reference has a declaration. Not checked here: the
 * ownership discipline (a moved place is not read again, no overlapping borrow is live at
 * a write, the argument for a parameter that is not `mut` has the mode of the parameter).
 */

import { CompilerBug } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { MirFn, MirProgram } from "./nodes.ts";
import { printFn } from "./print.ts";
import { checkBindings, checkRetRef } from "./verify-binding.ts";
import { checkCapabilities } from "./verify-caps.ts";
import { checkCellWrites } from "./verify-cells.ts";
import { checkFlow } from "./verify-flow.ts";
import { checkHandles } from "./verify-handles.ts";
import { checkIterated } from "./verify-loops.ts";
import { checkNotes } from "./verify-notes.ts";
import { checkFnPhase, checkTablePhase } from "./verify-phase.ts";
import { checkIds, checkReferences } from "./verify-refs.ts";
import { type MirIssue, printDamaged, VerifyContext, type VerifyOptions } from "./verify-report.ts";
import { checkDeclarations, checkLabels } from "./verify-scope.ts";
import { checkShared } from "./verify-shared.ts";
import { checkTables } from "./verify-tables.ts";
import { checkTypeIds } from "./verify-type-ids.ts";
import { checkTypes } from "./verify-types.ts";
import { checkPlaces, checkStatements } from "./verify-typing.ts";
import { forEachStmt } from "./walk.ts";

export { capModeCovers, requiredCaps } from "./verify-caps.ts";
export { definiteInit, type InitFacts, type LocalUse } from "./verify-init.ts";
export { coversEveryValue, type VariantTables } from "./verify-match.ts";
export { type IssueSeverity, MIR_RULES, type MirIssue, type MirRule, type VerifyOptions, type VerifyStatistics } from "./verify-report.ts";
export { RT_RESULT_RULES, RT_STATICS, type RtRule, type RtTyping } from "./verify-rt.ts";

/** Every issue of the program, those of the tables first. An empty list means the program is well formed. */
export function verifyMir(program: MirProgram, types: TypeInterner, options: VerifyOptions = {}): MirIssue[] {
  const cx = new VerifyContext(program, types, options);
  checkProgram(cx);
  if (options.statistics !== undefined) options.statistics.visited = cx.calls.visited;
  return cx.issues;
}

function checkProgram(cx: VerifyContext): void {
  checkShared(cx);
  if (cx.has("shared-node")) return;
  checkIds(cx);
  if (cx.has("table-id")) return;
  checkReferences(cx);
  if (cx.has("dangling-id")) return;
  checkTypeIds(cx);
  if (cx.has("dangling-id")) return;
  checkTypes(cx);
  if (cx.has("dangling-id")) return;
  checkTables(cx);
  checkTablePhase(cx);
  checkNotes(cx);
  const typed = !cx.has("type-layout");
  for (const fn of cx.program.fns) {
    checkFnPhase(cx, fn);
    checkRetRef(cx, fn);
    if (typed) checkBody(cx, fn);
    if (cx.capabilities) checkCapabilities(cx, fn);
  }
}

function checkBody(cx: VerifyContext, fn: MirFn): void {
  const { body } = fn;
  if (body === null) return;
  const structured = cx.passes(() => {
    checkDeclarations(cx, fn, body);
    checkLabels(cx, fn, body);
  });
  if (!cx.passes(() => checkPlaces(cx, fn, body))) return;
  checkStatements(cx, fn, body);
  checkBindings(cx, fn, body);
  checkCellWrites(cx, fn, body);
  checkIterated(cx, fn, body);
  forEachStmt(body, (stmt) => checkHandles(cx, fn, stmt));
  if (structured) checkFlow(cx, fn, body);
}

/** Issues listed in the message of an exception; the rest are counted. */
const LISTED = 20;

/** Throws CompilerBug when the program has an issue that is not a warning. `passName` is the pass that produced it. */
export function assertMirValid(program: MirProgram, types: TypeInterner, passName: string, options: VerifyOptions = {}): void {
  const errors = verifyMir(program, types, options).filter((issue) => issue.severity === "error");
  const [first] = errors;
  if (first === undefined) return;
  const lines = errors.slice(0, LISTED).map((issue) => `  ${issueText(program, issue)}`);
  if (errors.length > LISTED) lines.push(`  … and ${errors.length - LISTED} more`);
  const message = `invalid MIR after "${passName}" (phase ${program.phase}):\n${lines.join("\n")}`;
  const faulty = errors.find((issue) => issue.fn !== null)?.fn ?? null;
  if (faulty === null) throw new CompilerBug(message, { pass: passName });
  const detail = printDamaged(() => printFn(program.fns.get(faulty), program, types));
  throw new CompilerBug(message, { pass: passName, detail });
}

function issueText({ fns }: MirProgram, { rule, message, fn, stmt }: MirIssue): string {
  const where = fn === null ? "" : ` in "${fns.get(fn).name}"`;
  return `[${rule}]${where}: ${message}${stmt === null ? "" : `\n      at ${stmt}`}`;
}
