// Operators that evaluate an operand only on some paths: `?:`, `&&`, `||` and `??`.
//
// Each alternative stores its value in the destination, so no alternative is evaluated where
// JavaScript does not evaluate it, and a nested operator writes the same destination.

import type { HirCondExpr, HirExpr, HirLogicalExpr, HirOptChainExpr } from "../hir/nodes.ts";
import { rv } from "../mir/construct.ts";
import type { Place } from "../mir/nodes.ts";
import { unreachable } from "../support/assert.ts";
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
    case "cond": {
      const cond = lowerExpr(cx, expr.cond);
      return cx.f.if_(
        cond,
        () => store(cx, expr.then, into),
        () => store(cx, expr.else, into),
      );
    }
    case "logical":
      return logical(cx, expr, into);
    case "optChain":
      return lowerChainInto(cx, expr, into);
    default:
      return unreachable(expr, "operator");
  }
}

function logical(cx: FnCx, { op: operator, left, right }: HirLogicalExpr, into: Place | null): void {
  const { f } = cx;
  switch (operator) {
    case "and": {
      const first = lowerExpr(cx, left);
      return f.if_(first, () => store(cx, right, into), into === null ? undefined : () => f.assign(into, rv.use(f.bool(false))));
    }
    case "or": {
      const first = lowerExpr(cx, left);
      if (into === null) return f.if_(not(cx, first), () => lowerEffect(cx, right));
      return f.if_(
        first,
        () => f.assign(into, rv.use(f.bool(true))),
        () => lowerInto(cx, right, into),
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
          const value = readRef(cx, payload, left);
          f.assign(into, payload.ty === into.ty ? rv.use(value) : rv.some(into.ty, value));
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
