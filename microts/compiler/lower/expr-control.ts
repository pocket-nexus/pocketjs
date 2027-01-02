// Operators that evaluate an operand only on some paths: `?:`, `&&`, `||` and `??`.
//
// Each alternative stores its value in the destination, so no alternative is evaluated where
// JavaScript does not evaluate it, and a nested operator writes the same destination.

import type { HirCondExpr, HirExpr, HirLogicalExpr, HirOptChainExpr } from "../hir/nodes.ts";
import { decidedCondition } from "../hir/verify-flow.ts";
import { rv } from "../mir/construct.ts";
import type { Place } from "../mir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import { convert } from "./coerce-convert.ts";
import type { FnCx } from "./context.ts";
import { lowerEffect, lowerExpr, lowerInto, readRef } from "./expr.ts";
import { lowerReadPlace } from "./place.ts";
import { lowerChainInto } from "./place-chain.ts";
import { ifPresent, not } from "./place-option.ts";

export type ControlExpr = HirCondExpr | HirLogicalExpr | HirOptChainExpr;

export function isControl(expr: HirExpr): expr is ControlExpr {
  return expr.kind === "cond" || expr.kind === "logical" || expr.kind === "optChain";
}

/** Evaluates the operator. `into` has the type of the node; null when the value is not used. */
export function lowerControlInto(cx: FnCx, expr: ControlExpr, into: Place | null): void {
  switch (expr.kind) {
    case "cond":
      return lowerCondition(
        cx,
        expr.cond,
        () => store(cx, expr.then, into),
        () => store(cx, expr.else, into),
      );
    case "logical":
      return logical(cx, expr, into);
    case "optChain":
      return lowerChainInto(cx, expr, into);
    default:
      return unreachable(expr, "operator");
  }
}

/**
 * Evaluates the condition and runs one of the two alternatives. Where the condition is built
 * from `true` and `false` so that it goes one way only, the other alternative is left out: the
 * paths of the output are those on which the checks of the program rest.
 */
export function lowerCondition(cx: FnCx, cond: HirExpr, then: () => void, otherwise?: () => void): void {
  const { f } = cx;
  const decided = decidedCondition(cx.shared.types, cond);
  if (decided === null) return f.if_(lowerExpr(cx, cond), then, otherwise);
  lowerEffect(cx, cond);
  const taken = decided ? then : otherwise;
  if (taken !== undefined) f.scope(taken);
}

function logical(cx: FnCx, { op: operator, left, right }: HirLogicalExpr, into: Place | null): void {
  const { f } = cx;
  switch (operator) {
    case "and":
      return lowerCondition(cx, left, () => store(cx, right, into), into === null ? undefined : () => f.assign(into, rv.use(f.bool(false))));
    case "or": {
      if (into === null && decidedCondition(cx.shared.types, left) === null) return f.if_(not(cx, lowerExpr(cx, left)), () => lowerEffect(cx, right));
      return lowerCondition(
        cx,
        left,
        () => (into === null ? undefined : f.assign(into, rv.use(f.bool(true)))),
        () => store(cx, right, into),
      );
    }
    case "coalesce": {
      const first = lowerReadPlace(cx, left);
      if (into === null) return ifPresent(cx, first, null, () => lowerEffect(cx, right));
      return ifPresent(
        cx,
        first,
        (payload) => {
          // The analysis knows the read of the left side by its node.
          f.assign(into, rv.use(convert(cx, readRef(cx, payload, left), into.ty)));
        },
        () => lowerInto(cx, right, into),
      );
    }
    default:
      return unreachable(operator, "logical operator");
  }
}

function store(cx: FnCx, expr: HirExpr, into: Place | null): void {
  if (into === null) lowerEffect(cx, expr);
  else lowerInto(cx, expr, into);
}
