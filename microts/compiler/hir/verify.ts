/**
 * The HIR verifier. It runs on the output of a frontend and checks that the program has
 * the form `nodes.ts` and the operation files describe: ids resolve, references respect
 * the nesting of functions and blocks, control transfers have a target, a local has a value
 * where its function reads it, and every node has the type its parts give it. A failure is
 * a bug in the frontend, not in the user's program.
 *
 * Not checked, since the tree does not show it: whether a function that captures a local
 * runs before the local is assigned, and whether a module-level binding is read before its
 * module has initialised it.
 *
 * A check uses the types of the parts of a node only when they have no defect, so one
 * mistake gives one issue and not a chain of them.
 */

import { CompilerBug, unreachable } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { HirProgram } from "./nodes.ts";
import { printDef, printExpr, printStmt } from "./print.ts";
import { verifyBodies } from "./verify-body.ts";
import { VerifyContext } from "./verify-context.ts";
import type { HirIssue, HirVerifyOptions } from "./verify-rules.ts";
import { verifyTables } from "./verify-tables.ts";

export { completesNormally } from "./verify-flow.ts";
export { coercionIsLegal, findCoercion, findNarrowing, narrowIsLegal } from "./verify-coerce.ts";
export { HIR_CORE_RULES } from "./verify-rules.ts";
export type { HirIssue, HirIssueSubject, HirOpRule, HirRule, HirVerifyOptions, HirVocab } from "./verify-rules.ts";

/**
 * Every issue of a program: those of the tables, then those of the functions in definition
 * order, then those of the order in which their nodes run.
 */
export function verifyHir(program: HirProgram, types: TypeInterner, options: HirVerifyOptions = {}): HirIssue[] {
  const cx = new VerifyContext(program, types, options);
  if (verifyTables(cx)) verifyBodies(cx);
  return cx.issues;
}

/** A longer list of issues is cut off. */
const MAX_SHOWN = 5;

/** Throws a CompilerBug that names the first issues and shows their nodes. */
export function assertHirValid(program: HirProgram, types: TypeInterner, options: HirVerifyOptions = {}): void {
  const issues = verifyHir(program, types, options);
  const [first] = issues;
  if (first === undefined) return;
  const shown = issues.slice(0, MAX_SHOWN).map((issue) => describe(program, types, issue));
  if (issues.length > MAX_SHOWN) shown.push(`… and ${issues.length - MAX_SHOWN} more`);
  throw new CompilerBug(`invalid HIR: ${issues.length === 1 ? "1 issue" : `${issues.length} issues`}, first [${first.rule}] ${first.message}`, {
    pass: "hir/verify",
    detail: shown.join("\n"),
  });
}

function describe(program: HirProgram, types: TypeInterner, issue: HirIssue): string {
  const { rule, message, span } = issue;
  const node = nodeText(program, types, issue);
  const head = `[${rule}] ${message} (file ${span.file}, ${span.start}..${span.end})`;
  return node === "" ? head : `${head}\n${node.trimEnd().replaceAll(/^/gm, "    ")}`;
}

/** The program is damaged, so the printer may meet an id that is in no table. */
function nodeText(program: HirProgram, types: TypeInterner, issue: HirIssue): string {
  try {
    return subjectText(program, types, issue);
  } catch (error) {
    if (error instanceof CompilerBug) return `(not printable: ${error.message})`;
    throw error;
  }
}

function subjectText(program: HirProgram, types: TypeInterner, { subject }: HirIssue): string {
  switch (subject.kind) {
    case "program":
    case "module":
      return "";
    case "def":
      return printDef(program, types, subject.def);
    case "stmt":
      return printStmt(program, types, subject.stmt);
    case "expr":
      return printExpr(program, types, subject.expr, { types: "all" });
    default:
      return unreachable(subject, "issue subject");
  }
}
