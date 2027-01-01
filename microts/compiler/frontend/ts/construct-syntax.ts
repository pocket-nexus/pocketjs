// What the statements of a constructor do with `this`, read from the syntax before they are
// lowered.
import ts from "typescript";
import { isNamedAccess } from "./exprs-kit.ts";

/** The declaration of the field that `this.x` in a constructor names, or null for any other expression. */
export type FieldOf<F> = (node: ts.Expression) => F | null;

/**
 * Whether the code needs the instance itself: `this` alone, a method or an accessor, or any
 * `this` in an arrow function, which may run later. Reading or writing `this.field` does not.
 */
export function usesInstance<F>(node: ts.Node, fieldOf: FieldOf<F>, nested = false): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
  // These have a `this` of their own.
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassLike(node)) return false;
  if (ts.isObjectLiteralElementLike(node) && (ts.isMethodDeclaration(node) || ts.isAccessor(node))) return false;
  if (!nested && isNamedAccess(node) && fieldOf(node) !== null) return false;
  const inner = nested || ts.isArrowFunction(node);
  return ts.forEachChild(node, (child) => usesInstance(child, fieldOf, inner) || undefined) === true;
}

/**
 * The fields that have a value after the statements on every path, or null where the end is
 * not reached. An assignment counts in an expression statement, in a variable's initial
 * value, in a block, in both branches of an `if`, in the body of a `do`, and in a `switch`
 * with a `default` whose every clause has it. In other statements it does not.
 */
export function assignedFields<F>(statements: readonly ts.Statement[], fieldOf: FieldOf<F>): ReadonlySet<F> | null {
  const all = new Set<F>();
  for (const statement of statements) {
    const fields = assignedBy(statement, fieldOf);
    if (fields === null) return null;
    for (const field of fields) all.add(field);
  }
  return all;
}

function assignedBy<F>(node: ts.Statement, fieldOf: FieldOf<F>): ReadonlySet<F> | null {
  const values = (...nodes: readonly (ts.Expression | undefined)[]): Set<F> => new Set(nodes.flatMap((value) => (value === undefined ? [] : assignedIn(value, fieldOf))));
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return null;
  if (ts.isExpressionStatement(node)) return values(node.expression);
  if (ts.isVariableStatement(node)) return values(...node.declarationList.declarations.map(({ initializer }) => initializer));
  if (ts.isBlock(node)) return assignedFields(node.statements, fieldOf);
  if (ts.isDoStatement(node)) return hasJump(node.statement) ? new Set() : assignedBy(node.statement, fieldOf);
  if (ts.isSwitchStatement(node)) {
    const { clauses } = node.caseBlock;
    const paths = clauses.some(ts.isDefaultClause) ? clauses.map((_, i) => assignedFrom(clauses.slice(i), fieldOf)) : [new Set<F>()];
    const every = onEvery(paths);
    return every === null ? null : new Set([...values(node.expression), ...every]);
  }
  if (!ts.isIfStatement(node)) return new Set();
  const both = onEvery([assignedBy(node.thenStatement, fieldOf), node.elseStatement === undefined ? new Set<F>() : assignedBy(node.elseStatement, fieldOf)]);
  return both === null ? null : new Set([...values(node.expression), ...both]);
}

/** The fields all paths assign. A path that does not reach the end, null, asks for nothing. */
function onEvery<F>(paths: readonly (ReadonlySet<F> | null)[]): ReadonlySet<F> | null {
  const reached = paths.filter((path) => path !== null);
  const [first, ...others] = reached;
  return first === undefined ? null : new Set([...first].filter((field) => others.every((path) => path.has(field))));
}

/** The fields assigned from the start of the first clause to the `break` that leaves the switch. */
function assignedFrom<F>(clauses: readonly ts.CaseOrDefaultClause[], fieldOf: FieldOf<F>): ReadonlySet<F> | null {
  const flat = (statement: ts.Statement): readonly ts.Statement[] => (ts.isBlock(statement) ? statement.statements.flatMap(flat) : [statement]);
  const statements = clauses.flatMap((clause) => clause.statements.flatMap(flat));
  // A jump inside a statement leaves with what the statements before it assigned.
  const end = statements.findIndex(hasJump);
  return assignedFields(end < 0 ? statements : statements.slice(0, end), fieldOf);
}

/** Whether a `break` or `continue` can leave the body before its end. */
function hasJump(node: ts.Node): boolean {
  if (ts.isBreakOrContinueStatement(node)) return true;
  return ts.forEachChild(node, (child) => hasJump(child) || undefined) === true;
}

/** The fields an expression assigns whenever it is evaluated. */
function assignedIn<F>(node: ts.Expression, fieldOf: FieldOf<F>): readonly F[] {
  if (ts.isParenthesizedExpression(node)) return assignedIn(node.expression, fieldOf);
  if (!ts.isBinaryExpression(node)) return [];
  const kind = node.operatorToken.kind;
  if (kind === ts.SyntaxKind.CommaToken) return [...assignedIn(node.left, fieldOf), ...assignedIn(node.right, fieldOf)];
  return kind === ts.SyntaxKind.EqualsToken ? [...targetsOf(node.left, fieldOf), ...assignedIn(node.right, fieldOf)] : [];
}

function targetsOf<F>(node: ts.Expression, fieldOf: FieldOf<F>): readonly F[] {
  if (ts.isParenthesizedExpression(node)) return targetsOf(node.expression, fieldOf);
  // `target = default` in a pattern.
  if (ts.isBinaryExpression(node)) return targetsOf(node.left, fieldOf);
  if (ts.isSpreadElement(node)) return targetsOf(node.expression, fieldOf);
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => targetsOf(element, fieldOf));
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) return targetsOf(property.initializer, fieldOf);
      return ts.isSpreadAssignment(property) ? targetsOf(property.expression, fieldOf) : [];
    });
  }
  const field = fieldOf(node);
  return field === null ? [] : [field];
}
