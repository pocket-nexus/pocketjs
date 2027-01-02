// The result of a function: declared, or the common type of its `return` statements.
import type ts from "typescript";
import type { HirExpr, HirReturnStmt, HirStmt } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import { canBe } from "./absence.ts";
import { coerceTo, commonType, widenInferred } from "./coerce.ts";
import { returnInstance } from "./construct.ts";
import type { FnContext } from "./context.ts";
import { check, lowerExpr, synth } from "./dispatch.ts";
import { isOption } from "./exprs-kit.ts";

/** A `return` whose value is converted once the result type is known. */
interface OpenReturn {
  readonly stmt: { -readonly [K in keyof HirReturnStmt]: HirReturnStmt[K] };
  /** The returned expression; null for a bare `return`. */
  readonly node: ts.Expression | null;
  readonly at: ts.Node;
}

export class ReturnSlot {
  /** The result type: the awaited type of an async function. Null while it is inferred. */
  ty: TyId | null = null;
  /** In source order. Empty once `settleReturns` has run, and for a declared type. */
  readonly open: OpenReturn[] = [];
}

/** `return node`, or `return` when it is null. */
export function lowerReturn(cx: FnContext, node: ts.Expression | null, at: ts.Node): void {
  const { result, hir } = cx;
  const span = cx.span(at);
  if (cx.construction !== null) return returnInstance(cx, cx.construction, node, at);
  if (result.ty !== null) {
    if (node === null) return cx.emit(hir.return(absent(cx, result.ty, span), span));
    if (result.ty !== cx.types.unit) return cx.emit(hir.return(check(cx, node, result.ty), span));
    // Where `() => void` is expected the returned value is evaluated and dropped.
    const dropped = lowerExpr(cx, node, result.ty);
    if (dropped.ty === cx.types.unit) return cx.emit(hir.return(dropped, span));
    cx.emit(hir.exprStmt(dropped));
    return cx.emit(hir.return(null, span));
  }
  const value = node === null ? null : widenInferred(cx, synth(cx, node));
  const stmt: HirReturnStmt = { kind: "return", value, span };
  result.open.push({ stmt, node, at });
  cx.emit(stmt);
}

/** What the statements of a function say about its result besides their `return`s. */
export interface BodyEnd {
  readonly reachesEnd: boolean;
  /** Whether a function that returns nowhere has the result type `never`. */
  readonly neverReturns: boolean;
}

/**
 * Fixes the result type of a function without a return annotation and converts the values
 * of its `return` statements to it. Returns the statements that end the body: a body whose
 * end is reached yields an absent value.
 */
export function settleReturns(cx: FnContext, at: ts.Node, { reachesEnd, neverReturns }: BodyEnd): readonly HirStmt[] {
  const { result, types, hir } = cx;
  const open = result.open.splice(0);
  if (result.ty === null) {
    const values = open.map(({ stmt }) => stmt.value);
    const given = values.filter((value) => value !== null);
    if (given.length === 0) result.ty = neverReturns && values.length === 0 && !reachesEnd ? types.never : types.unit;
    else {
      const common = commonType(cx, given, at) ?? types.error;
      result.ty = (reachesEnd || given.length < values.length) && common !== types.error ? types.option(common) : common;
    }
  }
  const { ty } = result;
  for (const { stmt, node, at: where } of open) {
    stmt.value = stmt.value === null ? absent(cx, ty, stmt.span) : coerceTo(cx, stmt.value, ty, node ?? where);
  }
  if (!reachesEnd || ty === types.unit || ty === types.error) return [];
  const span = cx.span(at);
  if (canBe(cx, ty, "undefined")) return [hir.return(hir.none(ty, span), span)];
  // TypeScript rejects a body whose end is reached without a value, so its analysis found
  // that this one is not.
  return [hir.throw(hir.str("the end of a function without a result was reached", span), span)];
}

/** What `return` without a value yields. */
function absent(cx: FnContext, ty: TyId, span: Span): HirExpr | null {
  return isOption(cx, ty) && canBe(cx, ty, "undefined") ? cx.hir.none(ty, span) : null;
}
