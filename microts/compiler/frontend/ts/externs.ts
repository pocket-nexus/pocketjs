// Extern modules: what a declaration file of the application says the host provides.
import ts from "typescript";
import { bug } from "../../support/assert.ts";
import type { ModuleContext } from "./context.ts";
import { namesOf } from "./decls.ts";

type ExternStatement = ts.FunctionDeclaration | ts.VariableStatement;

/** The statements that declare values of the host. */
export function externStatements(container: ts.SourceFile | ts.ModuleDeclaration): readonly ts.Statement[] {
  return statementsOf(container).filter(isExternStatement);
}

/** Makes the definitions of an extern module. Their types may use any type of the application. */
export function declareExterns(module: ModuleContext): void {
  for (const node of statementsOf(module.unit.container)) {
    if (isExternStatement(node)) {
      if (ts.isFunctionDeclaration(node)) declareExternFunction(module, node);
      else declareExternVariables(module, node);
    } else if (ts.isClassDeclaration(node)) {
      reject(module, node.name ?? node, "a class in a declaration file", "write the class in the application, or declare functions for it");
    } else if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name) && (node.flags & ts.NodeFlags.GlobalAugmentation) === 0) {
      reject(module, node.name, "a namespace in a declaration file", "declare its members directly in the module");
    }
  }
}

function declareExternFunction(module: ModuleContext, node: ts.FunctionDeclaration): void {
  const { program } = module;
  const { checker, entities, hir, lowering } = program;
  const { name } = node;
  if (name === undefined) return reject(module, node, "a function without a name in a declaration file", "name the function");
  const symbol = checker.getSymbolAtLocation(name) ?? bug(`${name.text} has no symbol`);
  if (entities.get(symbol) !== undefined) {
    if (entities.get(symbol)?.kind !== "rejected") reject(module, name, "an overloaded function of the host", "declare one function per signature");
    return entities.set(symbol, { kind: "rejected" });
  }
  if (node.typeParameters !== undefined) {
    reject(module, name, "a generic function of the host", "declare one function per type");
    return entities.set(symbol, { kind: "rejected" });
  }
  const signature = checker.getSignatureFromDeclaration(node) ?? bug(`${name.text} has no signature`);
  const { params, ret, async } = lowering.within(null, () => lowering.lowerSignature(signature, node, { plainNumber: "declared" }));
  const named = params.map((ty, i) => {
    const parameter = node.parameters[i]?.name;
    return { name: parameter !== undefined && ts.isIdentifier(parameter) ? parameter.text : `arg${i}`, ty };
  });
  const def = hir.externFn({ name: name.text, module: module.id, span: program.span(node), params: named, ret, async });
  entities.set(symbol, { kind: "externFn", def });
  module.items.push(() => [def]);
}

function declareExternVariables(module: ModuleContext, { declarationList }: ts.VariableStatement): void {
  const { program } = module;
  const { checker, entities, hir, lowering } = program;
  const mutable = (declarationList.flags & ts.NodeFlags.Const) === 0;
  for (const node of declarationList.declarations) {
    for (const name of namesOf(node.name)) {
      const symbol = checker.getSymbolAtLocation(name) ?? bug(`${name.text} has no symbol`);
      const { type } = node;
      const ty = lowering.within(null, () => (type === undefined ? lowering.lower(checker.getTypeOfSymbol(symbol), name) : lowering.lowerTypeNode(type)));
      const def = hir.externGlobal({ name: name.text, module: module.id, span: program.span(name), ty, mutable });
      entities.set(symbol, { kind: "externGlobal", def });
      module.items.push(() => [def]);
    }
  }
}

function reject({ program }: ModuleContext, at: ts.Node, what: string, help: string): void {
  program.error("MT2001", at, `${what} is not supported`, { help });
}

function isExternStatement(node: ts.Statement): node is ExternStatement {
  return ts.isFunctionDeclaration(node) || ts.isVariableStatement(node);
}

function statementsOf(container: ts.SourceFile | ts.ModuleDeclaration): readonly ts.Statement[] {
  if (ts.isSourceFile(container)) return container.statements;
  return container.body !== undefined && ts.isModuleBlock(container.body) ? container.body.statements : [];
}
