// Tables from a syntax kind to the function that lowers it. This file imports no other
// part of the frontend: the files that fill a table import each other in cycles, and the
// helpers here have to exist while those files are evaluated.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { bug } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { FnContext } from "./context.ts";

/**
 * `expected` is the type the position asks for. Null: the expression decides its own type.
 * `unit`: the value is dropped, as in an expression statement. An entry uses it to type
 * literals, lambdas and aggregates, and may return an expression of another type, because
 * `check` converts the result.
 */
export type ExprLowering<N extends ts.Node = ts.Node> = (cx: FnContext, node: N, expected: TyId | null) => HirExpr;

/** Appends to the block under construction. */
export type StmtLowering<N extends ts.Node = ts.Node> = (cx: FnContext, node: N) => void;

export type ExprTable = ReadonlyMap<ts.SyntaxKind, ExprLowering>;
export type StmtTable = ReadonlyMap<ts.SyntaxKind, StmtLowering>;

type Guard<N extends ts.Node> = (node: ts.Node) => node is N;

/** The entry of one expression kind. `guard` is TypeScript's own test for the kind. */
export function expression<N extends ts.Node>(kind: ts.SyntaxKind, guard: Guard<N>, lower: ExprLowering<N>): readonly [ts.SyntaxKind, ExprLowering] {
  return [kind, (cx, node, expected) => lower(cx, guarded(node, guard), expected)];
}

/** The entry of one statement kind. */
export function statement<N extends ts.Node>(kind: ts.SyntaxKind, guard: Guard<N>, lower: StmtLowering<N>): readonly [ts.SyntaxKind, StmtLowering] {
  return [kind, (cx, node) => lower(cx, guarded(node, guard))];
}

/** An expression kind the language does not have. `what` names the construct as the author knows it, `help` says what to write. */
export function rejectedExpression(kind: ts.SyntaxKind, what: string, help: string): readonly [ts.SyntaxKind, ExprLowering] {
  return [kind, (cx, node) => cx.unsupported(node, what, help)];
}

export function rejectedStatement(kind: ts.SyntaxKind, what: string, help: string): readonly [ts.SyntaxKind, StmtLowering] {
  return [kind, (cx, node) => void cx.unsupported(node, what, help)];
}

/** The construct as it is called in the message for a kind without an entry. */
export function describeKind(kind: ts.SyntaxKind): string {
  const name = ts.SyntaxKind[kind] ?? `syntax kind ${kind}`;
  return `the construct ${name}`;
}

function guarded<N extends ts.Node>(node: ts.Node, guard: Guard<N>): N {
  return guard(node) ? node : bug(`the entry of ${ts.SyntaxKind[node.kind]} tests for another kind`);
}
