// Conversions and narrowings as expressions. The conversions of values are in
// `coerce-convert.ts` and `coerce-narrow.ts`; a narrowing to the payload of an option or to
// a member of a union is a place, which `place.ts` has.

import type { HirCoerceExpr, HirNarrowExpr } from "../hir/nodes.ts";
import type { Operand } from "../mir/nodes.ts";
import { convertBy } from "./coerce-convert.ts";
import { narrowValue } from "./coerce-narrow.ts";
import type { FnCx } from "./context.ts";
import { lowerExpr, readPlace } from "./expr.ts";

/** The value of a conversion that always succeeds. */
export function lowerCoerce(cx: FnCx, expr: HirCoerceExpr): Operand {
  return convertBy(cx, expr.how, lowerExpr(cx, expr.value), cx.ty(expr));
}

/** The value of a narrowing. With the proof "assert" a value outside the target type is a trap. */
export function lowerNarrow(cx: FnCx, expr: HirNarrowExpr): Operand {
  if (expr.how === "some" || expr.how === "variant") return readPlace(cx, expr);
  return narrowValue(cx, expr.how, lowerExpr(cx, expr.value), cx.ty(expr), expr.proof);
}
