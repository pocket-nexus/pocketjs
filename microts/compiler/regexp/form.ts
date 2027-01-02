// Which matcher a pattern gets. The direct form is a generated function without a stack; the
// table form is data for the one backtracking machine that all such patterns of a program
// share. The rule is the structure of the pattern: no size, count or target changes it.

import { unreachable } from "../support/assert.ts";
import { type Ambiguity, findAmbiguity } from "./ambiguity.ts";
import { type BlockReason, costOf, type Decision, type DirectCost, type DirectPlan, planDirect } from "./direct.ts";
import { isAnchored } from "./facts.ts";
import type { PatternIssue } from "./issues.ts";
import { keepGroups, type Matcher, type ResolvedPattern } from "./matcher.ts";
import { encodeTable, type PatternTable } from "./table.ts";
import type { TextRange } from "./syntax.ts";
import type { RegExpNeeds } from "./uses.ts";

/** `groups`: those that the program reads; the others leave no trace in the matcher. */
export interface FormOptions extends Pick<RegExpNeeds, "groups" | "searches"> {
  /** `table`: the program asks for the table form of every pattern. Default `auto`. */
  readonly form?: "auto" | "table";
  /** The limit of retries of the target. Default 1,000,000. */
  readonly maxRetries?: number;
}

export const DEFAULT_MAX_RETRIES = 1_000_000;

export interface FormReason {
  readonly text: string;
  /** The part of the pattern that decided, when one did. */
  readonly range?: TextRange;
}

export interface DirectForm {
  readonly kind: "direct";
  /** The matcher with only the groups that are read; the plan refers to its nodes. */
  readonly root: Matcher;
  readonly plan: DirectPlan;
  readonly cost: DirectCost;
  readonly ambiguity: Ambiguity;
  readonly reason: FormReason;
}

export interface TableForm {
  readonly kind: "table";
  readonly root: Matcher;
  readonly table: PatternTable;
  readonly ambiguity: Ambiguity;
  readonly reason: FormReason;
}

export type FormResult = DirectForm | TableForm | { readonly kind: "refused"; readonly issue: PatternIssue };

export function chooseForm(pattern: ResolvedPattern, options: FormOptions): FormResult {
  const { groups, searches, form = "auto", maxRetries = DEFAULT_MAX_RETRIES } = options;
  const root = keepGroups(pattern.root, groups);
  const plan = planDirect(root);
  const ambiguity = findAmbiguity(root, maxRetries, plan.kind === "plan" ? plan : undefined);
  if (plan.kind === "plan" && form === "auto") {
    const cost = costOf(root, plan, searches && !isAnchored(root));
    return { kind: "direct", root, plan, cost, ambiguity, reason: directReason(plan, cost) };
  }
  const table = encodeTable(root, pattern.points, plan.kind === "plan" ? plan : undefined);
  if (table.kind === "tooLarge") {
    const range = { start: 0, end: pattern.syntax.source.text.length };
    return { kind: "refused", issue: { code: "MT2503", severity: "error", range, message: `this pattern needs more than ${table.limit} in its table`, help: "split it into several patterns" } };
  }
  if (plan.kind === "plan") return { kind: "table", root, table, ambiguity, reason: { text: "the option regexp.form asks for tables" } };
  const { node, reason } = plan.blocker;
  return { kind: "table", root, table, ambiguity, reason: { text: blockText(reason), range: rangeOf(node) } };
}

function rangeOf({ start, end }: TextRange): TextRange {
  return { start, end };
}

function directReason(plan: DirectPlan, cost: DirectCost): FormReason {
  const [retry] = cost.retries;
  if (retry !== undefined) {
    const decision = plan.decisions.get(retry);
    const text = decision === undefined ? "" : decisionText(decision);
    return { text: cost.retries.length === 1 ? text : `${text}; ${cost.retries.length} such loops`, range: rangeOf(retry) };
  }
  const kinds = new Set([...plan.decisions.values()].map((decision) => decision.kind));
  if (kinds.size === 0) return { text: "the pattern has no choice" };
  if (kinds.has("firstArm") || kinds.has("untilFailure") || kinds.has("least")) {
    return { text: "each choice is decided by the next character, or nothing after it can fail" };
  }
  return { text: "each choice is decided by the next character" };
}

export function decisionText(decision: Decision): string {
  switch (decision.kind) {
    case "armByNext":
      return "the next character decides between the alternatives";
    case "firstArm":
      return "the first alternative that matches is final";
    case "retryArms":
      return "the rest is tried after each alternative";
    case "exact":
      return "the number of iterations is fixed";
    case "whileNext":
      return "the next character decides whether the repetition goes on";
    case "untilFailure":
      return "the repetition goes on until an iteration fails";
    case "least":
      return "the repetition stops at its least count";
    case "giveBack":
      return "the repetition gives iterations of one width back";
    case "takeMore":
      return "the repetition takes iterations of one width one by one";
    case "retryOptional":
      return "the rest is tried with the optional part and without it";
    default:
      return unreachable(decision, "decision");
  }
}

export function blockText(reason: BlockReason): string {
  switch (reason) {
    case "reference":
      return "a reference compares with text that the match has read";
    case "hole":
      return "run-time text is part of the pattern";
    case "lookbehind":
      return "a lookbehind reads towards the start of the text";
    case "emptyIteration":
      return "an iteration of this repetition can be empty";
    case "choice":
      return "two alternatives can start with one character, and a later failure can come back to the other one";
    case "width":
      return "this repetition and what follows it can start with one character, and its iterations have different widths";
    case "recordedIteration":
      return "this repetition and what follows it can start with one character, and a group that is read records each iteration";
    case "nested":
      return "this repetition and what follows it can start with one character, inside a part that is entered again";
    default:
      return unreachable(reason, "reason");
  }
}

/** The warning about time. */
export function ambiguityIssue(ambiguity: Ambiguity): PatternIssue | undefined {
  if (ambiguity.kind === "none") return undefined;
  return {
    code: "MT2508",
    severity: "warning",
    range: rangeOf(ambiguity.node),
    message:
      ambiguity.kind === "unknown"
        ? "this repetition is too large for the compiler to tell whether it can match one text in many ways; if it can, the search ends in the trap `regexp-limit` on a text that does not match"
        : "this repetition can match one text in so many ways that on a text that does not match, the search ends in the trap `regexp-limit`",
    help: "let each iteration start with a character that cannot continue the one before, or drop the inner repetition: `(?:a+)+` matches what `a+` matches",
  };
}
