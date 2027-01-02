// Optional chains.
//
// `a?.b.c(d)` is one `optChain`: when `a` holds a value it has a name, and the rest of the
// chain, to its end, is evaluated with it. So a chain is lowered from its first link, and
// each link hands its value to the links after it.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { callValue, lowerCallOn } from "./calls.ts";
import type { FnContext } from "./context.ts";
import { synth } from "./dispatch.ts";
import { ABSENCES } from "../../types/absence.ts";
import { chain, retested, withoutAbsences } from "./absence.ts";
import { accessedName, isNamedAccess, isOption, skipParens } from "./exprs-kit.ts";
import { assertPresent } from "./exprs-assert.ts";
import { narrowObject, readMember } from "./exprs-members.ts";
import { narrowReference } from "./narrow.ts";

type Rest = (value: HirExpr) => HirExpr;
type Link = ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression | ts.NonNullExpression;

export function lowerChain(cx: FnContext, node: Link, expected: TyId | null): HirExpr {
  const value = link(cx, node, expected, (result) => result);
  return value.ty === cx.types.error || expected === cx.types.unit ? value : narrowReference(cx, node, value, expected);
}

/** The value of `node`, handed to `rest`, which is the remainder of the chain. */
function link(cx: FnContext, node: ts.Expression, expected: TyId | null, rest: Rest): HirExpr {
  if (!isLink(node)) return rest(synth(cx, node));
  if (ts.isNonNullExpression(node)) return link(cx, node.expression, null, (value) => rest(assertPresent(cx, value, node)));
  if (!ts.isCallExpression(node)) {
    return link(cx, node.expression, null, (object) => present(cx, object, node, (held) => rest(narrowed(cx, node, readMember(cx, objectOf(cx, held, node), node)))));
  }
  const callee = skipParens(node.expression);
  const isMethod = isNamedAccess(callee) && (ts.isOptionalChain(callee) || node.questionDotToken !== undefined);
  // `a?.push(x)`: the array is an argument of the call.
  if (isMethod && node.questionDotToken === undefined) {
    return link(cx, callee.expression, null, (object) => present(cx, object, callee, (held) => rest(lowerCallOn(cx, node, objectOf(cx, held, callee), expected))));
  }
  return link(cx, callee, null, (fn) => present(cx, fn, node, (held) => rest(callValue(cx, node, held))));
}

function isLink(node: ts.Expression): node is Link {
  return ts.isOptionalChain(node) && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node) || ts.isNonNullExpression(node));
}

/** At `?.`, the rest of the chain with the value that is present. */
function present(cx: FnContext, value: HirExpr, node: Exclude<Link, ts.NonNullExpression>, rest: Rest): HirExpr {
  if (value.ty === cx.types.error) return value;
  const tested = node.questionDotToken === undefined ? value : retested(cx, value);
  if (node.questionDotToken !== undefined && isOption(cx, tested.ty)) return chain(cx, tested, rest, cx.span(node));
  // Behind the first `?.` the checker has found the value to be present.
  return rest(withoutAbsences(cx, value, ABSENCES, "flow"));
}

/** The value behind `?.`, narrowed to the members of a union that control flow leaves for the object of `node`. */
function objectOf(cx: FnContext, held: HirExpr, node: ts.PropertyAccessExpression | ts.ElementAccessExpression): HirExpr {
  return narrowObject(cx, held, node.expression, isNamedAccess(node) ? accessedName(node) : null);
}

function narrowed(cx: FnContext, node: ts.Expression, value: HirExpr): HirExpr {
  return value.ty === cx.types.error ? value : narrowReference(cx, node, value);
}
