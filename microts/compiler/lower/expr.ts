/**
 * Expressions: the dispatch over their kinds and the order of evaluation.
 *
 *   expr-operators.ts   unary and binary operators
 *   expr-control.ts     `?:`, `&&`, `||`, `??`
 *   expr-literals.ts    constants, objects, arrays and tuples
 *   expr-text.ts        templates and the text form of values
 *   expr-assign.ts      assignments
 *   place.ts            places; place-chain.ts: optional chains
 *   coerce.ts           conversions and narrowings
 *
 * An operand that reads a place is not a copy of the value: it denotes the place until the
 * statement that uses it. What is evaluated in between can write the place, so an operand
 * that is used later than it is evaluated goes through `keepAcross`.
 */

import { INTRINSICS } from "../hir/intrinsics.ts";
import { type HirExpr, isCoreExpr } from "../hir/nodes.ts";
import { type HirVisitor, walkExpr } from "../hir/visit.ts";
import { op, rv } from "../mir/construct.ts";
import { samePlace } from "../mir/dataflow-places.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { DefId } from "../support/ids.ts";
import { type PlaceRef, type Target, target } from "./binding.ts";
import { lowerCall } from "./call.ts";
import { lowerCoerce, lowerNarrow } from "./coerce.ts";
import type { FnCx } from "./context.ts";
import { lowerAssign } from "./expr-assign.ts";
import { isControl, lowerControlInto } from "./expr-control.ts";
import { lowerArray, lowerLiteral, lowerObjectLiteral, lowerTuple } from "./expr-literals.ts";
import { lowerBinary, lowerUnary } from "./expr-operators.ts";
import { lowerTemplate } from "./expr-text.ts";
import { lowerIntrinsic } from "./intrinsics.ts";
import { holdOperand } from "./notes.ts";
import { lowerReadPlace } from "./place.ts";
import { ifPresent } from "./place-option.ts";
import { canWrite } from "./place-writes.ts";
import { lowerStmt } from "./stmt.ts";
import { readTarget, valueOf, withTarget } from "./targets.ts";
import { describeNode, unsupported } from "./unsupported.ts";

/** The value of an expression: a constant, or a `read` of a place that holds it until the next write there. */
export function lowerExpr(cx: FnCx, expr: HirExpr): Operand {
  if (cx.isLeftOut(expr)) return unreachedValue(cx, expr);
  switch (expr.kind) {
    case "literal":
      return lowerLiteral(cx, expr);
    case "enumLit":
      return op.enumVariant(expr.variant, cx.ty(expr));
    case "local":
    case "global":
    case "field":
    case "keyedField":
    case "tupleField":
    case "index":
      return readPlace(cx, expr);
    case "lambda":
    case "fnRef":
      return functionValue(cx, expr, expr.def);
    case "unary":
      return lowerUnary(cx, expr);
    case "binary":
      return lowerBinary(cx, expr);
    case "logical":
    case "cond":
    case "optChain": {
      const ty = cx.ty(expr);
      if (ty === cx.shared.types.unit) {
        lowerControlInto(cx, expr, null);
        return cx.f.unit();
      }
      const value = cx.slot(ty);
      lowerControlInto(cx, expr, value);
      return op.read(value);
    }
    case "call":
      return lowerCall(cx, expr);
    case "intrinsic":
      return lowerIntrinsic(cx, expr);
    case "coerce":
      return lowerCoerce(cx, expr);
    case "narrow":
      return lowerNarrow(cx, expr);
    case "assign":
      return valueOf(cx, lowerAssign(cx, expr)());
    case "object":
      return lowerObjectLiteral(cx, expr);
    case "array":
      return lowerArray(cx, expr);
    case "tuple":
      return lowerTuple(cx, expr);
    case "template":
      return lowerTemplate(cx, expr);
    case "seq":
      // The variables stay in the open block: the value can name a place below one.
      for (const stmt of expr.stmts) lowerStmt(cx, stmt);
      return lowerExpr(cx, expr.value);
    case "error":
      return bug("a rejected program is lowered");
    case "await":
      return unsupported(describeNode(expr), expr.span);
    default:
      return isCoreExpr(expr) ? unreachable(expr, "expression") : unsupported(describeNode(expr), expr.span);
  }
}

/**
 * Stands for an expression that no path leads to: the one before it does not complete. The
 * local is never read.
 */
export function unreachedValue(cx: FnCx, expr: HirExpr): Operand {
  const ty = cx.ty(expr);
  cx.f.trap("unreachable");
  return ty === cx.shared.types.unit ? cx.f.unit() : op.read(cx.slot(ty));
}

/**
 * Evaluates an expression and stores its value. The place is evaluated before the value,
 * and is written once, after everything the expression evaluates.
 */
export function lowerInto(cx: FnCx, expr: HirExpr, into: Place): void {
  if (cx.isLeftOut(expr)) return cx.f.trap("unreachable");
  if (isControl(expr)) return lowerControlInto(cx, expr, into);
  if (expr.kind === "seq") {
    for (const stmt of expr.stmts) lowerStmt(cx, stmt);
    return lowerInto(cx, expr.value, into);
  }
  // The code after a value of type `never` is not reached, so there is nothing to store.
  if (expr.kind === "coerce" && expr.how === "from-never") return lowerEffect(cx, expr);
  const value = lowerExpr(cx, expr);
  if (value.kind === "read" && samePlace(value.place, into)) return;
  cx.f.assign(into, rv.use(value));
}

/** Evaluates an expression whose value is not used. */
export function lowerEffect(cx: FnCx, expr: HirExpr): void {
  if (cx.isLeftOut(expr)) return cx.f.trap("unreachable");
  switch (expr.kind) {
    case "logical":
    case "cond":
    case "optChain":
      return lowerControlInto(cx, expr, null);
    case "assign":
      lowerAssign(cx, expr);
      return;
    case "seq":
      for (const stmt of expr.stmts) lowerStmt(cx, stmt);
      return lowerEffect(cx, expr.value);
    case "coerce":
      lowerEffect(cx, expr.value);
      if (expr.how === "from-never") cx.f.trap("unreachable");
      return;
    default:
      // The value of any other expression is computed and left.
      lowerExpr(cx, expr);
  }
}

// ------------------------------------------------------------------------------------
// The order of evaluation
// ------------------------------------------------------------------------------------

/**
 * The values of expressions that are evaluated from left to right. A value that a later
 * expression can change is kept in a temporary.
 */
export function lowerOperands(cx: FnCx, exprs: readonly HirExpr[]): readonly Operand[] {
  // Nothing behind the last expression with an effect changes a value, and the first expression is behind none.
  let last = exprs.length - 1;
  while (last > 0 && !hasEffect(cx, exprs[last] ?? bug("an operand is missing"))) last--;
  return exprs.map((expr, i) => {
    const value = lowerExpr(cx, expr);
    return i < last ? keepAcross(cx, value, exprs.slice(i + 1, last + 1)) : value;
  });
}

/**
 * The operand for a use after `later` has been evaluated. The alias analysis has rejected a
 * program in which `later` writes a part of an object here, so what changes an object is a
 * new one in its place, and the temporary holds the old one.
 */
export function keepAcross(cx: FnCx, value: Operand, later: readonly HirExpr[]): Operand {
  if (value.kind === "const" || cx.isUnnamed(value.place)) return value;
  if (!isChangedBy(cx, target(value.place), later)) return holdOperand(cx, value, later);
  return cx.shared.tys.isAggregate(value.place.ty) ? cx.temp(value.place.ty, rv.use(value)) : cx.keep(value);
}

/** Whether evaluating the expressions can change what a location holds. */
export function isChangedBy(cx: FnCx, at: Target, later: readonly HirExpr[]): boolean {
  return later.some((expr) => hasEffect(cx, expr)) && canWrite(cx, { exprs: later }, at);
}

/** Whether the evaluation of an expression can change a variable or an object. A read that takes the object out of its place does. */
export function hasEffect({ shared }: FnCx, expr: HirExpr): boolean {
  let found = false;
  const visitor: HirVisitor = {
    enterExpr(at) {
      found ||= shared.alias.read(at.id) !== "read" || at.kind === "call" || at.kind === "assign" || at.kind === "await" || !isCoreExpr(at) || (at.kind === "intrinsic" && (INTRINSICS[at.op].effect !== "pure" || INTRINSICS[at.op].callbacks.length > 0));
      return !found;
    },
    enterStmt: () => !found,
  };
  walkExpr(expr, visitor);
  return found;
}

// ------------------------------------------------------------------------------------
// Places and functions as values
// ------------------------------------------------------------------------------------

/** The value of a place expression. */
export function readPlace(cx: FnCx, expr: HirExpr): Operand {
  if (expr.kind === "local") {
    const binding = cx.lookup(expr.local);
    if (binding.kind === "operand") return binding.operand;
  }
  return readRef(cx, lowerReadPlace(cx, expr), expr);
}

/**
 * The value at the location `expr` names. An object leaves its place where the alias
 * analysis has found that the place is overwritten or removed before it is read again.
 */
export function readRef(cx: FnCx, from: PlaceRef, expr: HirExpr): Operand {
  if (cx.shared.alias.read(expr.id) !== "take") return valueOf(cx, from);
  if (from.kind === "target") return takeFrom(cx, from);
  const { ty } = from;
  const value = cx.slot(ty);
  ifPresent(cx, from, (payload) => cx.f.assign(value, rv.some(ty, takeFrom(cx, payload))), () => cx.f.assign(value, rv.use(op.none(ty))));
  return op.read(value);
}

/** Takes the object out of a location. A type without a default value has nothing to leave there, so it is read. */
export function takeFrom(cx: FnCx, from: Target): Operand {
  const { facts } = cx.shared.tys;
  if (facts.copy(from.ty) || !facts.defaultable(from.ty)) return readTarget(cx, from);
  const value = cx.slot(from.ty);
  withTarget(cx, from, (place) => cx.f.assign(value, rv.take(place)));
  return op.read(value);
}

function functionValue(cx: FnCx, expr: HirExpr, def: DefId): Operand {
  const { closures, closureValues } = cx.shared;
  const cls = closures.classAt({ kind: "expr", expr: expr.id }) ?? bug(`the function "${cx.shared.nameOf(def)}" has no run-time value and is used as one`);
  // The first lowering of a class fixes its sum.
  cx.ty(expr);
  return closureValues.create(cx, cls, def);
}
