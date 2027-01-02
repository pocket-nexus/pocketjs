// Which types of the checker say what a name holds.
//
// The checker narrows a variable or a property at an assignment and at a test, and keeps the
// narrowed type over a call, although the function called can assign the variable. Such a type
// says what the program held at some time and not what it holds at the read. The type of an
// expression is settled when no code can make it untrue:
//
// - the name of a constant or of a member of an enum;
// - the name of a variable or a parameter that no code assigns after its declaration;
// - a member whose declared type is the type the checker gives, of an object whose own type
//   is settled.
import ts from "typescript";
import type { TsProgram } from "../../syntax/program.ts";
import { skipParens } from "./exprs-kit.ts";
import { symbolAt } from "./resolve.ts";

export class SettledTypes {
  /** The variables that are assigned, by file. Code of another file cannot assign a variable. */
  private readonly assigned = new Map<ts.SourceFile, ReadonlySet<ts.Symbol>>();

  private readonly checker: ts.TypeChecker;

  constructor(private readonly program: TsProgram) {
    this.checker = program.checker;
  }

  isSettled(at: ts.Expression): boolean {
    const { program } = this;
    const node = skipParens(at);
    if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return false;
    const symbol = symbolAt(program, node);
    if (symbol === undefined) return false;
    if ((symbol.flags & ts.SymbolFlags.EnumMember) !== 0) return true;
    if (this.hasDeclaredType(node, symbol)) return ts.isIdentifier(node) || isScope(symbolAt(program, node.expression)) || this.isSettled(node.expression);
    return isVariable(symbol) && !this.isAssigned(symbol);
  }

  private hasDeclaredType(node: ts.Expression, symbol: ts.Symbol): boolean {
    const [declared, read] = [this.checker.getTypeOfSymbol(symbol), this.checker.getTypeAtLocation(node)];
    // The checker has two objects for the type of a literal, so identity does not do.
    return declared === read || (this.checker.isTypeAssignableTo(declared, read) && this.checker.isTypeAssignableTo(read, declared));
  }

  /** An imported name and a member of `import * as` name the variable of the module that declares it. */
  private isAssigned(found: ts.Symbol): boolean {
    const symbol = (found.flags & ts.SymbolFlags.Alias) !== 0 ? this.checker.getAliasedSymbol(found) : found;
    const { valueDeclaration } = symbol;
    if (valueDeclaration === undefined) return true;
    if (isConstant(valueDeclaration)) return false;
    const file = valueDeclaration.getSourceFile();
    const known = this.assigned.get(file);
    if (known !== undefined) return known.has(symbol);
    const names = new Set<ts.Symbol>();
    this.collect(file, names);
    this.assigned.set(file, names);
    return names.has(symbol);
  }

  private collect(node: ts.Node, into: Set<ts.Symbol>): void {
    if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) this.addTargets(node.left, into);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && isStep(node.operator)) this.addTargets(node.operand, into);
    if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) this.addTargets(node.initializer, into);
    ts.forEachChild(node, (child) => this.collect(child, into));
  }

  /** The variables a target assigns. A name inside a pattern that is read there, as in a default, counts as assigned. */
  private addTargets(target: ts.Node, into: Set<ts.Symbol>): void {
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) return;
    const symbol = ts.isIdentifier(target) ? symbolAt(this.program, target) : undefined;
    if (symbol !== undefined) into.add(symbol);
    ts.forEachChild(target, (child) => this.addTargets(child, into));
  }
}

/** A module, an enum or a class: its members belong to no value. */
function isScope(symbol: ts.Symbol | undefined): boolean {
  return symbol !== undefined && (symbol.flags & (ts.SymbolFlags.Alias | ts.SymbolFlags.Enum | ts.SymbolFlags.Module | ts.SymbolFlags.Class)) !== 0;
}

function isVariable(symbol: ts.Symbol): boolean {
  return (symbol.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Alias)) !== 0;
}

function isConstant(declaration: ts.Declaration): boolean {
  return ts.isVariableDeclaration(declaration) && (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0;
}

function isAssignment(operator: ts.SyntaxKind): boolean {
  return operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
}

function isStep(operator: ts.SyntaxKind): boolean {
  return operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken;
}
