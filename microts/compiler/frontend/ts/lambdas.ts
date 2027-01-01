// Functions as values and function bodies.
import ts from "typescript";
import { completesNormally } from "../../hir/verify-flow.ts";
import type { HirBlock, HirExpr, HirParam } from "../../hir/nodes.ts";
import { bug } from "../../support/assert.ts";
import { lowerConstructorBody } from "./construct.ts";
import type { FnContext } from "./context.ts";
import { INSTEAD_OF_GENERATOR } from "./decls.ts";
import { lowerExpr, lowerStatements } from "./dispatch.ts";
import type { ExpectedFn, FnEntity } from "./entities.ts";
import { lowerParameters } from "./params.ts";
import { lowerReturn, settleReturns } from "./returns.ts";
import { declareFunction, defineFunction, functionRef } from "./signatures.ts";
import { emitDropped } from "./stmts.ts";

export { wrapFunction } from "./adapt.ts";

/**
 * An arrow function, a function expression or a method of an object literal as a value:
 * makes the definition with its body and returns the `lambda` node. `expected` is what the
 * position asks for; `expectedFn` in `coerce.ts` reads it from a type.
 */
export function lowerLambda(cx: FnContext, node: ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration, expected: ExpectedFn | null): HirExpr {
  if (node.asteriskToken !== undefined) return cx.unsupported(node.name ?? node, "a generator function", INSTEAD_OF_GENERATOR);
  if (node.typeParameters !== undefined) {
    cx.error("MT1039", node, "a generic function is used as a value", { help: "declare the function with `function` or as the value of a `const`, and call it by name" });
    return cx.poisoned(node);
  }
  const name = node.name !== undefined && ts.isIdentifier(node.name) ? node.name.text : "lambda";
  const fn = declareFunction(cx.module, { name, node, at: node, role: "lambda", parent: cx, expected });
  defineFunction(fn);
  return functionRef(cx, fn, node);
}

/**
 * The parameters and the block of a function. Leaves the result type of the function in
 * `fn.cx.result.ty`.
 */
export function lowerFunctionBody(fn: FnEntity): { readonly params: readonly HirParam[]; readonly body: HirBlock } {
  const { cx, node, role } = fn;
  if (role === "constructor") return lowerConstructorBody(fn);
  const source = node?.body ?? bug(`${fn.name} has no body`);
  const { stmts, value: params } = cx.collect(() => {
    const made = lowerParameters(fn);
    if (ts.isBlock(source)) lowerStatements(cx, source.statements);
    else if (cx.result.ty === cx.types.unit) emitDropped(cx, lowerExpr(cx, source, cx.types.unit));
    else lowerReturn(cx, source, source);
    return made;
  });
  const end = settleReturns(cx, node?.name ?? source, {
    reachesEnd: completesNormally(cx.types, stmts),
    // TypeScript gives `void` to a declaration without a `return`, also when it always throws.
    neverReturns: node !== null && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)),
  });
  return { params, body: cx.hir.block([...stmts, ...end], cx.span(source)) };
}
