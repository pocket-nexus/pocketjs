// The four entry points of the lowering. A construct is lowered by the entry its syntax
// kind has in `EXPRESSIONS` (exprs.ts) or `STATEMENTS` (stmts.ts).
import ts from "typescript";
import type { HirBlock, HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { coerceTo } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { hoist } from "./decls.ts";
import { EXPRESSIONS } from "./exprs.ts";
import { STATEMENTS } from "./stmts.ts";
import { describeKind } from "./table.ts";

/** An expression that gives itself a type, bottom-up. */
export function synth(cx: FnContext, node: ts.Expression): HirExpr {
  return lowerExpr(cx, node, null);
}

/** An expression in a position of type `expected`. The result has that type, or is an error. */
export function check(cx: FnContext, node: ts.Expression, expected: TyId): HirExpr {
  return coerceTo(cx, lowerExpr(cx, node, expected), expected, node);
}

/** Like `check` without the conversion: the result may have another type than `expected`. */
export function lowerExpr(cx: FnContext, node: ts.Expression, expected: TyId | null): HirExpr {
  const entry = EXPRESSIONS.get(node.kind);
  return entry === undefined ? cx.unsupported(node, describeKind(node.kind)) : entry(cx, node, expected);
}

/** Appends the statement to the block under construction. */
export function lowerStmt(cx: FnContext, node: ts.Statement): void {
  const entry = STATEMENTS.get(node.kind);
  if (entry === undefined) cx.unsupported(node, describeKind(node.kind));
  else entry(cx, node);
}

/** The statements of one scope: their declarations are visible in all of them. */
export function lowerStatements(cx: FnContext, statements: readonly ts.Statement[]): void {
  hoist(cx, statements, "local");
  for (const statement of statements) lowerStmt(cx, statement);
}

/** A block of its own for a block, or for the single statement of an `if` or a loop. */
export function lowerBlock(cx: FnContext, node: ts.Statement): HirBlock {
  return cx.block(cx.span(node), () => (ts.isBlock(node) ? lowerStatements(cx, node.statements) : lowerStmt(cx, node)));
}
