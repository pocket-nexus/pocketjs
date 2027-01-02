// `throw`: the program stops with a message.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { TypeQuery } from "../../hir/verify-types.ts";
import type { FnContext } from "./context.ts";
import { withoutParentheses } from "./decls.ts";
import { check, synth } from "./dispatch.ts";
import { resolve } from "./resolve.ts";

export function lowerThrow(cx: FnContext, node: ts.ThrowStatement): void {
  const { hir, types } = cx;
  const expression = withoutParentheses(node.expression);
  const value = ts.isNewExpression(expression) || ts.isCallExpression(expression) ? (messageOf(cx, expression) ?? synth(cx, expression)) : synth(cx, expression);
  // An operand that does not return leaves nothing to throw.
  if (value.ty === types.never) return cx.emit(hir.exprStmt(value));
  if (new TypeQuery(types).isDisplayable(value.ty)) return cx.emit(hir.throw(value, cx.span(node)));
  const problem = cx.unsupported(node.expression, `throwing a value of type ${cx.program.typeText(value.ty)}`, "throw an `Error` with a message, or a string");
  cx.emit(hir.throw(problem, cx.span(node)));
}

/**
 * The message of an error object of JavaScript's library that is made to be thrown. An
 * object without a message has the empty one. Null for any other expression.
 */
function messageOf(cx: FnContext, node: ts.NewExpression | ts.CallExpression): HirExpr | null {
  const { checker } = cx;
  if (resolve(cx, node.expression).kind !== "library" || !isError(cx, node)) return null;
  const [message, options] = node.arguments ?? [];
  if (options !== undefined) return cx.unsupported(options, "the second argument of an error", "put what caused the error in the message");
  if (message === undefined) return cx.hir.str("", cx.span(node));
  // The first argument of `AggregateError` is a list of errors.
  const [parameter] = checker.getResolvedSignature(node)?.parameters ?? [];
  const declared = parameter === undefined ? undefined : checker.getNonNullableType(checker.getTypeOfSymbol(parameter));
  if (declared === undefined || (declared.flags & ts.TypeFlags.String) === 0) return cx.unsupported(message, "an error that holds other errors", "throw an `Error` with a message");
  return check(cx, message, cx.types.str);
}

/** Whether the value is an `Error`, as the global declaration of that type says. */
function isError({ checker }: FnContext, node: ts.Expression): boolean {
  const symbol = checker.resolveName("Error", undefined, ts.SymbolFlags.Interface, false);
  return symbol !== undefined && checker.isTypeAssignableTo(checker.getTypeAtLocation(node), checker.getDeclaredTypeOfSymbol(symbol));
}
