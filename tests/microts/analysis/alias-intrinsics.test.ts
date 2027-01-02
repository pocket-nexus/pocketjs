// The alias analysis treats a library operation it has no entry for as one that reads its
// arguments and gives a new value. The table of the intrinsics says for which ones that holds.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { INTRINSICS, intrinsicInfo, type IntrinsicId } from "../../../microts/compiler/hir/intrinsics.ts";

const FILE = new URL("../../../microts/compiler/analysis/alias-build-intrinsics.ts", import.meta.url);

/** The labels of the switch over the operation in `lowerIntrinsic`. */
function entries(): ReadonlySet<string> {
  const source = ts.createSourceFile("alias-build-intrinsics.ts", readFileSync(FILE, "utf8"), ts.ScriptTarget.Latest, true);
  const fn = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "lowerIntrinsic");
  const byOperation = fn?.body?.statements.find(ts.isSwitchStatement);
  const labels = byOperation?.caseBlock.clauses.flatMap((clause) => (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression) ? [clause.expression.text] : []));
  return new Set(labels);
}

test("every intrinsic that writes, calls back or gives a part of an argument has an entry in the alias analysis", () => {
  const known = entries();
  expect(known.size).toBeGreaterThan(30);
  const ids = Object.keys(INTRINSICS) as IntrinsicId[];
  const missing = ids.filter((id) => {
    const { mutates, callbacks, resultAliases } = intrinsicInfo(id);
    return (mutates.length > 0 || callbacks.length > 0 || resultAliases.length > 0) && !known.has(id);
  });
  expect(missing).toEqual([]);
  expect([...known].filter((id) => !ids.some((other) => other === id))).toEqual([]);
});
