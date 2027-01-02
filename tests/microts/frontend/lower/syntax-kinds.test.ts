// Every expression and every statement of the installed TypeScript is lowered, or rejected
// with a message of its own. A kind that a new version adds fails here.
import { expect, test } from "bun:test";
import ts from "typescript";
import { EXPRESSIONS } from "../../../../microts/compiler/frontend/ts/exprs.ts";
import { STATEMENTS } from "../../../../microts/compiler/frontend/ts/stmts.ts";

/** Kinds that no source text without a syntax error produces. */
const NOT_IN_SOURCE: ReadonlySet<ts.SyntaxKind> = new Set([
  // A modifier or a decorator without a declaration; the parser reports it.
  ts.SyntaxKind.MissingDeclaration,
  // Made by the emitter of TypeScript.
  ts.SyntaxKind.NotEmittedStatement,
  ts.SyntaxKind.PartiallyEmittedExpression,
  ts.SyntaxKind.CommaListExpression,
  ts.SyntaxKind.SyntheticExpression,
]);

/** The kinds for which TypeScript's own test holds. The test reads the kind of the node and nothing else. */
function kindsOf(isOne: (node: ts.Node) => boolean): readonly ts.SyntaxKind[] {
  const kinds = Array.from({ length: ts.SyntaxKind.Count }, (_, kind): ts.SyntaxKind => kind);
  return kinds.filter((kind) => !NOT_IN_SOURCE.has(kind) && isOne({ kind } as ts.Node));
}

const names = (kinds: readonly ts.SyntaxKind[]): readonly string[] => kinds.map((kind) => ts.SyntaxKind[kind]);

test("every kind of expression has an entry", () => {
  const kinds = kindsOf(ts.isExpression);
  expect(kinds).toContain(ts.SyntaxKind.BinaryExpression);
  expect(names(kinds.filter((kind) => !EXPRESSIONS.has(kind)))).toEqual([]);
});

test("every kind of statement has an entry", () => {
  const kinds = kindsOf(ts.isStatement);
  expect(kinds).toContain(ts.SyntaxKind.IfStatement);
  expect(names(kinds.filter((kind) => !STATEMENTS.has(kind)))).toEqual([]);
});

test("every entry belongs to an expression or a statement", () => {
  expect(names([...EXPRESSIONS.keys()].filter((kind) => !kindsOf(ts.isExpression).includes(kind)))).toEqual([]);
  expect(names([...STATEMENTS.keys()].filter((kind) => !kindsOf(ts.isStatement).includes(kind)))).toEqual([]);
});
