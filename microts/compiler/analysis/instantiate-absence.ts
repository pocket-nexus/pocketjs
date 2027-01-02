// The form of the operations on `undefined` and `null` for the concrete types of an instance.
//
// The frontend names an absent value: `x === null`, `x ?? y`, a narrowing without `null`. The
// analyses and the lowering follow one option at a time. Here the named form becomes that of
// the types, for every function:
//
// - a test is a constant where the type answers it, and `isSome` where the option admits one
//   absent value; `isNull` and `isUndefined` are left for a type that admits both;
// - `null` at an option of `undefined` is `null` of the inner type under a `some` coercion;
// - a narrowing that takes out both absent values is two, one per option, so a narrowed place
//   stays a place. One that takes out `null` and leaves `undefined` is an optional chain;
// - an optional chain and the left side of `??` test one option: a chain over two options is
//   a chain in a chain, whose inner one yields `undefined` for `null`.

import { assert } from "../support/assert.ts";
import type { LocalId, TyId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import { absencesOf, admits, presentPart } from "../types/absence.ts";
import type { HirExprDraft } from "../hir/clone.ts";
import type { HirExpr, HirLiteral, HirStmt } from "../hir/nodes.ts";
import type { TypeQuery } from "../hir/verify-types.ts";

type DraftOf<K extends HirExpr["kind"]> = Extract<HirExprDraft, { readonly kind: K }>;

/** What building a node asks of the instance. */
export interface AbsenceContext {
  readonly query: TypeQuery;
  issue(draft: HirExprDraft): HirExpr;
  /** A local for the value below an option. */
  binder(ty: TyId, span: Span): LocalId;
}

export function literal(cx: AbsenceContext, value: HirLiteral, ty: TyId, span: Span): HirExpr {
  return cx.issue({ kind: "literal", ty, span, value });
}

/** `undefined` at a type that was written as an option: `option(undefined)` is `undefined`. */
export function absent(cx: AbsenceContext, ty: TyId, span: Span): HirExpr {
  return literal(cx, { kind: ty === cx.query.types.unit ? "unit" : "none" }, ty, span);
}

/** `null` at a type that admits it. */
export function nullAt(cx: AbsenceContext, ty: TyId, span: Span): HirExpr {
  const option = cx.query.as(ty, "option");
  if (option?.absent !== "undefined") return literal(cx, { kind: "null" }, ty, span);
  return cx.issue({ kind: "coerce", ty, span, how: "some", value: nullAt(cx, option.inner, span) });
}

/** Evaluates `first` for its effects, then `value`. */
export function after(cx: AbsenceContext, first: readonly HirExpr[], value: HirExpr): HirExpr {
  const stmts = first.map((expr): HirStmt => ({ kind: "expr", expr, span: expr.span }));
  return cx.issue({ kind: "seq", ty: value.ty, span: value.span, stmts, value });
}

/** An absent value at a type that admits it, after the expression that yields nothing else. Null for any other types. */
export function absentAs(cx: AbsenceContext, value: HirExpr, ty: TyId): HirExpr | null {
  const { types } = cx.query;
  if (value.ty === types.unit && admits(types, ty, "undefined")) return after(cx, [value], absent(cx, ty, value.span));
  return value.ty === types.null && admits(types, ty, "null") ? after(cx, [value], nullAt(cx, ty, value.span)) : null;
}

/** The value without the conversions that only add an absent value to its type: what a test of it asks is the same. */
function unlifted(cx: AbsenceContext, value: HirExpr): HirExpr {
  if (value.kind !== "coerce" || (value.how !== "some" && value.how !== "map-option")) return value;
  const { types } = cx.query;
  const isLift = presentPart(types, value.value.ty) === presentPart(types, value.ty);
  return isLift ? unlifted(cx, value.value) : value;
}

/** `isSome`, `isNull` and `isUndefined`, for an operand that is no error and can have a value. */
export function absenceTest(cx: AbsenceContext, draft: DraftOf<"unary">): HirExpr {
  const { types } = cx.query;
  const { op, ty, span } = draft;
  const operand = unlifted(cx, draft.operand);
  const own = absencesOf(types, operand.ty);
  const isAlwaysAbsent = presentPart(types, operand.ty) === types.never;
  const answer = (value: boolean): HirExpr => after(cx, [operand], literal(cx, { kind: "bool", value }, ty, span));
  if (op === "isSome") {
    if (own.length === 0) return answer(true);
    return isAlwaysAbsent ? answer(false) : cx.issue({ ...draft, operand });
  }
  if (!own.includes(op === "isNull" ? "null" : "undefined")) return answer(false);
  if (own.length === 2) return cx.issue({ ...draft, operand });
  if (isAlwaysAbsent) return answer(true);
  const isSome = cx.issue({ kind: "unary", ty, span, op: "isSome", operand });
  return cx.issue({ kind: "unary", ty, span, op: "not", operand: isSome });
}

/** A `some` narrowing to another type, one option at a time. */
export function withoutAbsence(cx: AbsenceContext, draft: DraftOf<"narrow">): HirExpr {
  const { query } = cx;
  const { types } = query;
  const { value, ty, span } = draft;
  const option = query.as(value.ty, "option");
  assert(option !== null, "a some narrowing takes an option");
  if (option.inner === ty) return cx.issue(draft);
  // Without `null` the one value of `null | undefined` is `undefined`.
  if (ty === types.unit) return after(cx, [value], absent(cx, ty, span));
  const left = query.as(ty, "option");
  if (left === null) return withoutAbsence(cx, { ...draft, value: cx.issue({ ...draft, ty: option.inner }) });
  const some = (held: HirExpr): HirExpr => cx.issue({ ...draft, value: held, ty: left.inner });
  return chainOver(cx, value, option.inner, some, span);
}

/** An optional chain over the outer option of `base`. */
function chainOver(cx: AbsenceContext, base: HirExpr, inner: TyId, build: (held: HirExpr) => HirExpr, span: Span): HirExpr {
  const binder = cx.binder(inner, span);
  const body = build(cx.issue({ kind: "local", ty: inner, span: base.span, local: binder }));
  return cx.issue({ kind: "optChain", ty: cx.query.types.option(body.ty), span, base, binder, body });
}

/** What `build` makes from the value below every option of `base` but the last, and from `base` itself when it has one option. */
export function belowOuter(cx: AbsenceContext, base: HirExpr, until: TyId, build: (last: HirExpr) => HirExpr, span: Span): HirExpr {
  const option = cx.query.as(base.ty, "option");
  const isLast = option === null || option.inner === until || !cx.query.is(option.inner, "option");
  return isLast ? build(base) : chainOver(cx, base, option.inner, (held) => belowOuter(cx, held, until, build, span), span);
}

/** `left ?? right` for a left side that is no error. The result has the type of the right side. */
export function coalesced(cx: AbsenceContext, draft: DraftOf<"logical">, convert: (value: HirExpr) => HirExpr): HirExpr {
  const { types } = cx.query;
  const left = unlifted(cx, draft.left);
  const present = presentPart(types, left.ty);
  if (absencesOf(types, left.ty).length === 0) return convert(left);
  if (present === types.never) return after(cx, [left], draft.right);
  return cx.issue({ ...draft, left: belowOuter(cx, left, present, (last) => (last === left ? last : chainOver(cx, last, present, (held) => held, last.span)), left.span) });
}
