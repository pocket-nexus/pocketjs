// Which modules the import and export declarations of a module evaluate at run time.
import ts from "typescript";
import type { ProgramContext } from "./context.ts";

export interface ModuleEdge {
  readonly specifier: ts.StringLiteral;
  /**
   * The names the declaration brings in as values. Null for `import "m"` and
   * `export * from "m"`, which bring in the module as a whole.
   */
  readonly names: readonly ts.Symbol[] | null;
}

/**
 * The imports and re-exports that remain in the JavaScript TypeScript emits, in source
 * order. An import of names that are only used as types is dropped there, and its module
 * is not evaluated for it. Under `verbatimModuleSyntax` only a declaration that is `type`
 * as a whole is dropped: `import { type T } from "m"` evaluates the module.
 */
export function moduleEdges(program: ProgramContext, statements: readonly ts.Statement[]): readonly ModuleEdge[] {
  const verbatim = program.program.program.getCompilerOptions().verbatimModuleSyntax === true;
  let used: ReadonlySet<ts.Symbol> | null = null;
  const edges: ModuleEdge[] = [];
  for (const node of statements) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier;
      const { importClause } = node;
      if (importClause === undefined) {
        edges.push({ specifier, names: null });
        continue;
      }
      if (importClause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      used ??= valuesUsed(program, statements);
      const values = used;
      const names = importedNames(importClause).flatMap((name) => {
        const symbol = program.checker.getSymbolAtLocation(name);
        return symbol !== undefined && values.has(symbol) ? [symbol] : [];
      });
      if (names.length > 0) edges.push({ specifier, names });
      else if (verbatim) edges.push({ specifier, names: null });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      if (node.isTypeOnly) continue;
      const { exportClause, moduleSpecifier: specifier } = node;
      if (exportClause === undefined || ts.isNamespaceExport(exportClause)) {
        edges.push({ specifier, names: null });
        continue;
      }
      const names = exportClause.elements.flatMap((element) => {
        const symbol = element.isTypeOnly ? undefined : program.checker.getSymbolAtLocation(element.name);
        return symbol !== undefined && isValue(program, symbol) ? [symbol] : [];
      });
      if (names.length > 0) edges.push({ specifier, names });
      else if (verbatim) edges.push({ specifier, names: null });
    }
  }
  return edges;
}

/** The names an import clause declares, without those marked `type`. */
function importedNames(clause: ts.ImportClause): readonly ts.Identifier[] {
  const names = clause.name === undefined ? [] : [clause.name];
  const { namedBindings } = clause;
  if (namedBindings === undefined) return names;
  if (ts.isNamespaceImport(namedBindings)) return [...names, namedBindings.name];
  return [...names, ...namedBindings.elements.filter((element) => !element.isTypeOnly).map((element) => element.name)];
}

/** The import aliases that the statements refer to where a value is meant. */
function valuesUsed(program: ProgramContext, statements: readonly ts.Statement[]): ReadonlySet<ts.Symbol> {
  const { checker } = program;
  // A reference to an alias has the name of the alias. The symbol of every other name is not asked for.
  const names = new Set(statements.flatMap((node) => (ts.isImportDeclaration(node) && node.importClause !== undefined ? importedNames(node.importClause).map(({ text }) => text) : [])));
  const used = new Set<ts.Symbol>();
  const add = (symbol: ts.Symbol | undefined): void => {
    if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0 && isValue(program, symbol)) used.add(symbol);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly || node.moduleSpecifier !== undefined || node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) return;
      for (const element of node.exportClause.elements) if (!element.isTypeOnly) add(checker.getExportSpecifierLocalTargetSymbol(element));
      return;
    }
    if (ts.isIdentifier(node)) {
      if (!names.has(node.text)) return;
      add(ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : program.program.symbolOf(node));
      return;
    }
    ts.forEachChild(node, visit);
  };
  for (const statement of statements) visit(statement);
  return used;
}

function isValue({ checker, entities }: ProgramContext, symbol: ts.Symbol): boolean {
  const target = entities.canonical(symbol);
  return !checker.isUnknownSymbol(target) && (target.flags & ts.SymbolFlags.Value) !== 0;
}
