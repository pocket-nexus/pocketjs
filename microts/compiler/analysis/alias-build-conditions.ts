// Conditions. The operands of `!`, `&&` and `||` lead to where the whole condition does, so
// that each edge of the graph carries what its tests have found.

import type { HirCompareOp, HirExpr } from "../hir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { consume } from "./alias-build-exprs.ts";
import { indexValue, presentElement } from "./alias-build-positions.ts";
import type { Builder } from "./alias-build.ts";
import type { Bound, BoundOp, Op } from "./alias-ops.ts";

/** Evaluates the condition and leaves the current block: to `yes` when it is true, else to `no`. */
export function lowerCondition(b: Builder, cond: HirExpr, yes: number, no: number): void {
  if (cond.kind === "unary" && cond.op === "not") return lowerCondition(b, cond.operand, no, yes);
  if (cond.kind === "logical" && cond.op !== "coalesce") {
    const right = b.newBlock();
    if (cond.op === "and") lowerCondition(b, cond.left, right, no);
    else lowerCondition(b, cond.left, yes, right);
    b.enter(right);
    return lowerCondition(b, cond.right, yes, no);
  }
  consume(b, cond);
  b.jumpMarked(
    [
      { to: yes, mark: { kind: "test", cond, holds: true }, known: knownWhen(b, cond, true) },
      { to: no, mark: { kind: "test", cond, holds: false }, known: knownWhen(b, cond, false) },
    ],
    cond.span,
  );
}

/** What a test says about a position on one of its two edges. */
function knownWhen(b: Builder, cond: HirExpr, holds: boolean): Op | null {
  if (cond.kind !== "unary") return boundOf(b, cond, holds);
  const { op, operand, span } = cond;
  // An element that is `undefined` or `null` is one too, and `isNull` finds it.
  if (holds ? op !== "isSome" && op !== "isNull" : op !== "isUndefined") return null;
  if (operand.kind === "index") return presentElement(b, operand);
  return operand.kind === "local" && !b.isAssigned(operand.local) ? { kind: "present", span, local: operand.local } : null;
}

/** What a comparison of an integer variable with a constant says on one of its two edges. */
function boundOf(b: Builder, cond: HirExpr, holds: boolean): BoundOp | null {
  if (cond.kind !== "binary") return null;
  const { op, left, right, span } = cond;
  if (op !== "eq" && op !== "ne" && op !== "lt" && op !== "le" && op !== "gt" && op !== "ge") return null;
  const [variable, constant] = [testedVariable(b, left), constantOf(b, right)];
  if (variable !== null && constant !== null) return boundOp(variable, holds ? op : NEGATED[op], constant, span);
  const [other, value] = [testedVariable(b, right), constantOf(b, left)];
  return other !== null && value !== null ? boundOp(other, MIRRORED[holds ? op : NEGATED[op]], value, span) : null;
}

const NEGATED: Readonly<Record<HirCompareOp, HirCompareOp>> = { eq: "ne", ne: "eq", lt: "ge", ge: "lt", gt: "le", le: "gt" };
const MIRRORED: Readonly<Record<HirCompareOp, HirCompareOp>> = { eq: "eq", ne: "ne", lt: "gt", gt: "lt", le: "ge", ge: "le" };

function boundOp(local: LocalId, op: HirCompareOp, value: number, span: Span): BoundOp | null {
  const made = (kind: Bound["kind"], limit: number): BoundOp => ({ kind: "bound", span, local, bound: { kind, value: limit } });
  switch (op) {
    case "lt":
      return made("most", value - 1);
    case "le":
      return made("most", value);
    case "gt":
      return made("least", value + 1);
    case "ge":
      return made("least", value);
    case "ne":
      return made("not", value);
    case "eq":
      // The tests that matter are of a sign, and equality with a constant is one number.
      return made(value >= 0 ? "least" : "most", value);
    default:
      return unreachable(op, "comparison");
  }
}

/**
 * The variable a comparison tests. `i + 1 > 0` says nothing about `i`, since the sum can
 * wrap around. `--i` is an assignment, whose value is the one the variable has then.
 */
function testedVariable(b: Builder, expr: HirExpr): LocalId | null {
  if (expr.kind === "assign") return testedVariable(b, expr.place);
  const value = indexValue(b, expr);
  return value.kind === "affine" && value.offset === 0 ? value.base : null;
}

function constantOf(b: Builder, expr: HirExpr): number | null {
  const value = indexValue(b, expr);
  return value.kind === "affine" && value.base === null && Number.isSafeInteger(value.offset) ? value.offset : null;
}

/** Runs one of two alternatives and continues after both. */
export function choose(b: Builder, cond: HirExpr, then: () => void, otherwise: () => void): void {
  const [yes, no, end] = [b.newBlock(), b.newBlock(), b.newBlock()];
  lowerCondition(b, cond, yes, no);
  b.enter(yes);
  then();
  b.jump(end);
  b.enter(no);
  otherwise();
  b.jump(end);
  b.enter(end);
}

/** `left ?? right` after `left`: runs `right` where the value is absent. */
export function whenAbsent(b: Builder, left: HirExpr, right: () => void, present: () => void): void {
  b.branch(
    () => {
      b.mark({ kind: "presence", expr: left, isPresent: true }, left.span);
      present();
    },
    () => {
      b.mark({ kind: "presence", expr: left, isPresent: false }, left.span);
      right();
    },
  );
}
