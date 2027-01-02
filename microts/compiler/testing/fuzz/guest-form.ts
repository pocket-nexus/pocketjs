// The script the guest runs for a program: the program without its module syntax, in which
// five functions of `guest-script.ts` stand where the languages differ or a run has to be
// bounded.
//
// - `$tick()` is the first statement of each body of a function or a loop.
// - `$made(e)` counts the elements or code units that the expression makes, and refuses an
//   array with a hole.
// - `$passed(xs)` counts the elements that a method of an array goes through.
// - `$some(x)` is `x!`, which native code checks.
// - `$set(xs, i, v)` is `xs[i] = v`, which native code refuses beyond the length.
//
// The form depends on the text alone, so a program from a file and the same program from a
// seed have one meaning.

import ts from "typescript";

export interface GuestForm {
  readonly script: string;
  /** The exported functions whose name starts with `case_`, in order. */
  readonly cases: readonly string[];
}

/** Methods of arrays and strings whose result has elements or code units of its own. */
const MAKERS: ReadonlySet<string> = new Set([
  "concat", "slice", "map", "filter", "flat", "flatMap", "splice", "toSpliced", "toReversed", "toSorted", "with", "fill", "from", "of",
  "split", "join", "repeat", "padStart", "padEnd", "replace", "replaceAll", "toUpperCase", "toLowerCase", "substring",
]);
/** Methods of arrays that go through the array and give no new one. */
const PASSERS: ReadonlySet<string> = new Set(["push", "pop", "shift", "unshift", "splice", "reverse", "sort", "copyWithin", "includes", "indexOf", "lastIndexOf"]);

export function guestFormOf(source: string): GuestForm {
  const file = ts.createSourceFile("program.ts", source, ts.ScriptTarget.Latest, true);
  const cases = file.statements.flatMap((node) =>
    ts.isFunctionDeclaration(node) && node.name?.text.startsWith("case_") && node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) ? [node.name.text] : [],
  );

  /** The text of a node from its first token on, with the forms of the nodes inside it. */
  const inside = (node: ts.Node): string => {
    let text = "";
    let at = node.getStart(file);
    ts.forEachChild(node, (child) => {
      // A node that the parser adds for a missing token has no text.
      if (child.end === child.pos) return;
      text += source.slice(at, child.getStart(file)) + form(child);
      at = child.end;
    });
    return text + source.slice(at, node.end);
  };

  const form = (node: ts.Node): string => {
    const text = ownForm(node);
    if (isBody(node)) return ts.isBlock(node) ? `{ $tick();${text.slice(1)}` : ts.isStatement(node) ? `{ $tick(); ${text} }` : `($tick(), ${text})`;
    return text;
  };

  const ownForm = (node: ts.Node): string => {
    if (node.kind === ts.SyntaxKind.ExportKeyword) return "";
    // A type is erased, and a member of an enum is a constant.
    if (ts.isImportDeclaration(node) && node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) return "";
    if (ts.isTypeNode(node) || ts.isEnumDeclaration(node)) return source.slice(node.getStart(file), node.end);
    if (ts.isNonNullExpression(node)) return isChecked(node) ? `$some(${form(node.expression)})` : form(node.expression);
    if (ts.isSpreadElement(node) && ts.isCallOrNewExpression(node.parent)) return `...$made(${form(node.expression)})`;
    if (ts.isBinaryExpression(node)) return binary(node);
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(ts.isSpreadElement) && !isTarget(node) ? `$made(${inside(node)})` : inside(node);
    if (ts.isTemplateExpression(node)) return ts.isTaggedTemplateExpression(node.parent) ? inside(node) : `$made(${inside(node)})`;
    if (ts.isCallExpression(node)) return call(node);
    return inside(node);
  };

  const binary = (node: ts.BinaryExpression): string => {
    const { left, operatorToken, right } = node;
    const target = placeIn(left);
    switch (operatorToken.kind) {
      case ts.SyntaxKind.EqualsToken:
        return ts.isElementAccessExpression(target) ? `$set(${form(target.expression)}, ${form(target.argumentExpression)}, ${form(right)})` : inside(node);
      case ts.SyntaxKind.PlusEqualsToken:
        return `$made(${inside(node)})`;
      case ts.SyntaxKind.PlusToken: {
        // The sum around this one counts what this one makes.
        let around: ts.Node = node.parent;
        while (ts.isParenthesizedExpression(around)) around = around.parent;
        return ts.isBinaryExpression(around) && around.operatorToken.kind === ts.SyntaxKind.PlusToken ? inside(node) : `$made(${inside(node)})`;
      }
      default:
        return inside(node);
    }
  };

  const call = (node: ts.CallExpression): string => {
    const { expression: callee, parent } = node;
    if (!ts.isPropertyAccessExpression(callee)) return inside(node);
    const name = callee.name.text;
    const isPasser = PASSERS.has(name) && !ts.isOptionalChain(node) && callee.expression.kind !== ts.SyntaxKind.SuperKeyword;
    const text = isPasser ? `$passed(${form(callee.expression)})${source.slice(callee.expression.end, callee.end)}${argumentsOf(node)}` : inside(node);
    // `a?.b().c` ends at `a` when that is absent, so the chain is not cut in its middle.
    const isCut = ts.isOptionalChain(node) && ts.isOptionalChain(parent) && parent.expression === node;
    return MAKERS.has(name) && !isCut ? `$made(${text})` : text;
  };
  const argumentsOf = (node: ts.CallExpression): string => `(${node.arguments.map(form).join(", ")})`;

  return { script: inside(file), cases };
}

/** The body of a function or a loop. */
function isBody(node: ts.Node): boolean {
  const { parent } = node;
  if (parent === undefined) return false;
  if (ts.isFunctionLike(parent)) return "body" in parent && parent.body === node;
  return ts.isIterationStatement(parent, false) && parent.statement === node;
}

/**
 * Whether `x!` is an expression of its own. It is a part of an assigned place, of the call
 * of a method, which needs its object, and of an optional chain, which it does not end.
 */
function isChecked(node: ts.NonNullExpression): boolean {
  if (ts.isNonNullChain(node) || isTarget(node)) return false;
  const called = placeIn(node.expression);
  return !(ts.isCallExpression(node.parent) && node.parent.expression === node && (ts.isPropertyAccessExpression(called) || ts.isElementAccessExpression(called)));
}

/** The expression without the parentheses and the `!` around it. */
function placeIn(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? placeIn(node.expression) : node;
}

/** Whether the expression is assigned as a whole, on its own or as a part of a pattern. */
function isTarget(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    return parent.left === node && kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
  }
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === node;
  if (ts.isPropertyAssignment(parent)) return isTarget(parent.parent);
  if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)) return isTarget(parent);
  return false;
}
