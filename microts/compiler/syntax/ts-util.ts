// Helpers over the TypeScript API. They use the public API only.
import ts from "typescript";

/** The symbol an import, re-export or export specifier finally denotes. */
export function resolveAlias(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The declaration that gives the symbol its value, else its first declaration. */
export function declarationOf(symbol: ts.Symbol): ts.Declaration | undefined {
  return symbol.valueDeclaration ?? symbol.declarations?.[0];
}

/** The module symbol of a file, or undefined for a script (a file without import or export). */
export function moduleSymbolOfFile(file: ts.SourceFile, checker: ts.TypeChecker): ts.Symbol | undefined {
  return ts.isExternalModule(file) ? checker.getSymbolAtLocation(file) : undefined;
}

/** The type alias declaration of a symbol. TypeScript permits one per symbol. */
export function aliasDeclarationOf(symbol: ts.Symbol): ts.TypeAliasDeclaration | undefined {
  return symbol.declarations?.find(ts.isTypeAliasDeclaration);
}

/** The type reference that is the whole body of an alias (`type A = B<…>`), if it is one. */
export function aliasedReference(symbol: ts.Symbol): ts.TypeReferenceNode | undefined {
  const declaration = aliasDeclarationOf(symbol);
  if (declaration === undefined) return undefined;
  const body = skipTypeParentheses(declaration.type);
  return ts.isTypeReferenceNode(body) ? body : undefined;
}

/** The symbol a type reference names, with import aliases resolved. */
export function referencedSymbol(node: ts.TypeReferenceNode, checker: ts.TypeChecker): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node.typeName);
  return symbol === undefined ? undefined : resolveAlias(symbol, checker);
}

function skipTypeParentheses(node: ts.TypeNode): ts.TypeNode {
  let inner = node;
  while (ts.isParenthesizedTypeNode(inner)) inner = inner.type;
  return inner;
}

export interface EnclosingAlias {
  readonly alias: ts.TypeAliasDeclaration;
  /** Whether the node is the whole body, or one member of an intersection in it. */
  readonly position: "body" | "member";
}

/** The type alias a type literal or function type is written in, or undefined elsewhere. */
export function enclosingAlias(node: ts.Node): EnclosingAlias | undefined {
  let position: EnclosingAlias["position"] = "body";
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (ts.isTypeAliasDeclaration(current)) return { alias: current, position };
    if (ts.isIntersectionTypeNode(current)) position = "member";
    else if (!ts.isParenthesizedTypeNode(current)) return undefined;
  }
  return undefined;
}

/** The specifiers of the import and export declarations of a file, in source order. */
export function moduleSpecifiers(file: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const { moduleSpecifier } = statement;
    if (moduleSpecifier !== undefined && ts.isStringLiteral(moduleSpecifier)) out.push(moduleSpecifier.text);
  }
  return out;
}

/** The expression with parentheses, `!`, `as`, `satisfies`, `<T>x` and `x<T>` wrappers removed. */
export function skipWrappers(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isNonNullExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isTypeAssertionExpression(inner) ||
    ts.isExpressionWithTypeArguments(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/** The symbol an identifier, member access or wrapped form of them denotes, with aliases resolved. */
export function symbolOfExpression(node: ts.Expression, checker: ts.TypeChecker): ts.Symbol | undefined {
  const inner = skipWrappers(node);
  const symbol = checker.getSymbolAtLocation(nameOfAccess(inner));
  return symbol === undefined ? undefined : resolveAlias(symbol, checker);
}

/** The node that carries the symbol: `b` in `a.b`, the literal in `a["b"]`. */
function nameOfAccess(node: ts.Expression): ts.Node {
  if (ts.isPropertyAccessExpression(node)) return node.name;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression;
  return node;
}

/** Variables a file declares in `declare global { … }`, by name. */
export function globalAugmentations(file: ts.SourceFile, checker: ts.TypeChecker): Map<string, ts.Symbol> {
  const out = new Map<string, ts.Symbol>();
  for (const statement of file.statements) {
    if (!ts.isModuleDeclaration(statement) || (statement.flags & ts.NodeFlags.GlobalAugmentation) === 0) continue;
    if (statement.body === undefined || !ts.isModuleBlock(statement.body)) continue;
    for (const inner of statement.body.statements) {
      if (!ts.isVariableStatement(inner)) continue;
      for (const { name } of inner.declarationList.declarations) {
        const symbol = ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
        if (symbol !== undefined) out.set(symbol.name, symbol);
      }
    }
  }
  return out;
}
