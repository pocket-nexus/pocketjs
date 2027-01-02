// The types that the applications of the repository declare and compute.
import { expect, test } from "bun:test";
import ts from "typescript";
import { Session } from "../../../microts/compiler/driver/session.ts";
import { nodeSourceHost } from "../../../microts/compiler/driver/source-host-node.ts";
import { TypeLowering } from "../../../microts/compiler/frontend/ts/types.ts";
import { type DefId, idOf } from "../../../microts/compiler/support/ids.ts";
import { createProgram } from "../../../microts/compiler/syntax/program.ts";
import { WELL_KNOWN } from "../../../microts/compiler/syntax/wellknown.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { JSX_TYPES, ROOT } from "../syntax/fixtures.ts";

/** Nodes whose type is the type of a value. A reference to a function that is called is not one. */
function isTyped(node: ts.Node): boolean {
  if (ts.isVariableDeclaration(node)) return ts.isIdentifier(node.name);
  return (
    (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
    ts.isParameter(node) ||
    ts.isBindingElement(node) ||
    ts.isPropertySignature(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isCallExpression(node) ||
    ts.isConditionalExpression(node) ||
    ts.isBinaryExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isJsxElement(node)
  );
}

test.each(["solid-aot-lab", "hero", "ipodnano-hero"])("%s", (app) => {
  const rootDir = `${ROOT}/apps/${app}`;
  const entry = `${rootDir}/app.tsx`;
  const session = new Session({ app: { rootDir, entry, framework: "solid" }, host: nodeSourceHost() });
  const program = createProgram(session, [entry, JSX_TYPES]);
  expect(program.reportTsDiagnostics()).toBe(false);
  const { checker } = program;
  const lowering = new TypeLowering(session, program, session.table(WELL_KNOWN), new TypeInterner());

  let count = 0;
  let parameters = 0;
  const visit = (node: ts.Node): void => {
    const inside = (): void => {
      if (isTyped(node)) {
        count++;
        if (ts.isTypeNode(node)) lowering.lowerTypeNode(node, { plainNumber: "inferred" });
        else lowering.lower(checker.getTypeAtLocation(node), node, { plainNumber: "inferred" });
      }
      ts.forEachChild(node, visit);
    };
    const defs = new Map<ts.Symbol, DefId>();
    if (ts.isFunctionDeclaration(node)) {
      for (const parameter of node.typeParameters ?? []) {
        const symbol = checker.getSymbolAtLocation(parameter.name);
        if (symbol !== undefined) defs.set(symbol, idOf<DefId>(parameters++));
      }
    }
    lowering.withTypeParams(defs, inside);
  };
  for (const file of program.program.getSourceFiles()) if (program.isApplicationFile(file)) visit(file);

  expect(count).toBeGreaterThan(50);
  expect(session.diagnostics.all().map((d) => `${session.sources.format(d.primary)} ${d.code} ${d.message}`)).toEqual([]);
});
