// `delete o.p`.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { absentValue } from "./absence.ts";
import type { FnContext } from "./context.ts";
import { isNamedAccess, skipParens } from "./exprs-kit.ts";
import { lowerPlace } from "./places.ts";

/**
 * An optional property has one absent value, so its removal stores `undefined`. The value
 * of the expression is `true`.
 */
export function lowerDelete(cx: FnContext, node: ts.DeleteExpression): HirExpr {
  const { hir, types } = cx;
  const target = skipParens(node.expression);
  const rejected = (): HirExpr => cx.unsupported(node, "`delete` of this expression", "delete an optional property by its name, or remove an element with `splice`");
  if (!isNamedAccess(target) || ts.isOptionalChain(target)) return rejected();
  return cx.sequence(cx.span(node), () => {
    const place = lowerPlace(cx, target);
    if (place === null) return cx.poisoned(node);
    const object = place.kind === "field" ? types.get(place.object.ty) : null;
    const isOptional = place.kind === "field" && object?.kind === "object" && types.fieldOf(object.shape, place.name)?.optional === true;
    if (!isOptional) return rejected();
    cx.emit(hir.exprStmt(hir.assign(place, "set", absentValue(cx, "undefined", place.ty, place.span), cx.span(node))));
    return hir.bool(true, cx.span(node));
  });
}
