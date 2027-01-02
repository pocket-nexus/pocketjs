// The script the guest runs for a program: the program without its module syntax, in which
// the functions of `guest-script.ts` stand where the languages differ or a run has to be
// bounded.
//
// - `$tick(n)` is the first statement of the body of a loop, and `$enter(n)` of the body of a
//   function, which ends with `$leave()`. `n` is the number of operations in the body, which
//   bounds the statements the compiler makes of it.
// - `$made(e)` counts the elements or code units that the expression makes, and refuses an
//   array with a hole.
// - `$passed(xs)` counts the elements that a method of an array goes through.
// - `$some(x)` is `x!`, which native code checks.
// - `$at(xs, i).v` is the assigned place `xs[i]`, which native code refuses beyond the
//   length. With `true` as a third argument it is `xs[i]!`, whose old value is checked where
//   the assignment reads it. It is a place in JavaScript too, so the array and the index are
//   evaluated where those of `xs[i]` are, in a pattern and in the head of a loop as well.
//
// - `$std` has the functions of the standard library, which the program imports.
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

/** Functions of the standard library that do the same. */
const STD_MAKERS: ReadonlySet<string> = new Set(["fill", "map", "filter", "codePoints"]);
const STD: ReadonlySet<string> = new Set(["@pocketjs/framework/solid/std", "@pocketjs/framework/vue-vapor/std"]);

export function guestFormOf(source: string): GuestForm {
  const file = ts.createSourceFile("program.ts", source, ts.ScriptTarget.Latest, true);
  const cases = file.statements.flatMap((node) =>
    ts.isFunctionDeclaration(node) && node.name?.text.startsWith("case_") && node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) ? [node.name.text] : [],
  );
  const counter = new OperationCounter(file);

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
    const { parent } = node;
    if (isLoopBody(node)) {
      const tick = `$tick(${counter.inLoop(parent as ts.IterationStatement)});`;
      return ts.isBlock(node) ? `{ ${tick}${text.slice(1)}` : `{ ${tick} ${text} }`;
    }
    if (isFunctionBody(node)) {
      const enter = `$enter(${counter.inFunction(parent as ts.FunctionLikeDeclaration)})`;
      return ts.isBlock(node) ? `{ ${enter}; try {${text.slice(1)} finally { $leave(); } }` : `(${enter}, $leave(${text}))`;
    }
    return text;
  };

  const ownForm = (node: ts.Node): string => {
    if (node.kind === ts.SyntaxKind.ExportKeyword) return "";
    // A type is erased, and a member of an enum is a constant.
    if (ts.isImportDeclaration(node)) return importOf(node);
    // `export {}` makes a file a module, and every other list of this form names what is declared elsewhere.
    if (ts.isExportDeclaration(node) && node.moduleSpecifier === undefined) return ";";
    if (ts.isTypeNode(node) || ts.isEnumDeclaration(node)) return source.slice(node.getStart(file), node.end);
    if (ts.isElementAccessExpression(node) && assignmentTo(node) !== null) return elementTarget(node);
    if (ts.isNonNullExpression(node)) return isChecked(node) ? `$some(${form(node.expression)})` : form(node.expression);
    if (ts.isSpreadElement(node) && ts.isCallOrNewExpression(node.parent)) return `...$made(${form(node.expression)})`;
    if (ts.isBinaryExpression(node)) return checkedName(node, node.left, binary(node));
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return isUpdate(node.operator) ? checkedName(node, node.operand, inside(node)) : inside(node);
    if (ts.isPropertyAccessExpression(node) && isCheckedPlace(node) && ts.isIdentifier(node.name)) return `$at(${form(node.expression)}, "${node.name.text}", true).v`;
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(ts.isSpreadElement) && assignmentTo(node) === null ? `$made(${inside(node)})` : inside(node);
    if (ts.isTemplateExpression(node)) return ts.isTaggedTemplateExpression(node.parent) ? inside(node) : `$made(${inside(node)})`;
    if (ts.isCallExpression(node)) return call(node);
    return inside(node);
  };

  /** An import of another module stays, and the script does not parse. */
  const importOf = ({ importClause, moduleSpecifier, end }: ts.ImportDeclaration): string => {
    if (importClause === undefined || importClause.phaseModifier === ts.SyntaxKind.TypeKeyword) return "";
    const names = importClause.namedBindings;
    if (!ts.isStringLiteral(moduleSpecifier) || !STD.has(moduleSpecifier.text) || names === undefined || !ts.isNamedImports(names)) return source.slice(importClause.parent.getStart(file), end);
    return `const { ${names.elements.filter(({ isTypeOnly }) => !isTypeOnly).map(({ name, propertyName }) => (propertyName === undefined ? name.text : `${propertyName.text}: ${name.text}`)).join(", ")} } = $std;`;
  };

  const elementTarget = (node: ts.ElementAccessExpression): string => `$at(${form(node.expression)}, ${form(node.argumentExpression)}${isCheckedPlace(node) ? ", true" : ""}).v`;

  /** `x! += 1` for a name: the name is checked before the right side runs. */
  const checkedName = (node: ts.Expression, target: ts.Expression, text: string): string => {
    const place = placeIn(target);
    return ts.isIdentifier(place) && isCheckedPlace(place) ? `($some(${place.text}), ${text})` : text;
  };

  const binary = (node: ts.BinaryExpression): string => {
    const { operatorToken, right } = node;
    switch (operatorToken.kind) {
      case ts.SyntaxKind.PlusEqualsToken: {
        // The text before is kept, so the appended units alone are made.
        const added = withoutParentheses(right);
        const isCounted = isSum(added) || ts.isTemplateExpression(added);
        return `${form(node.left)} += ${isCounted ? form(right) : `$made(${form(right)})`}`;
      }
      case ts.SyntaxKind.PlusToken: {
        // The sum around this one counts what this one makes.
        let around: ts.Node = node.parent;
        while (ts.isParenthesizedExpression(around)) around = around.parent;
        return isSum(around) ? inside(node) : `$made(${inside(node)})`;
      }
      default:
        return inside(node);
    }
  };

  const call = (node: ts.CallExpression): string => {
    const { expression: callee, parent } = node;
    if (!ts.isPropertyAccessExpression(callee)) return ts.isIdentifier(callee) && STD_MAKERS.has(callee.text) ? `$made(${inside(node)})` : inside(node);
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

/** Counts the operations that one run of a body has: its expressions and statements without names, and without the bodies inside it. */
class OperationCounter {
  /** What the fields of the classes add to each `new`. */
  private readonly fields: number;

  constructor(file: ts.SourceFile) {
    let fields = 0;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyDeclaration(node)) fields += this.of(node.initializer);
      ts.forEachChild(node, visit);
    };
    this.fields = 0;
    visit(file);
    this.fields = fields;
  }

  inLoop(node: ts.IterationStatement): number {
    let head = 0;
    if (ts.isForStatement(node)) head = this.of(node.condition) + this.of(node.incrementor);
    else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) head = this.of(node.initializer);
    else if (ts.isWhileStatement(node) || ts.isDoStatement(node)) head = this.of(node.expression);
    return 1 + head + this.of(node.statement);
  }

  inFunction(node: ts.FunctionLikeDeclaration): number {
    return 1 + node.parameters.reduce((sum, parameter) => sum + this.of(parameter), 0) + this.of("body" in node ? node.body : undefined);
  }

  private of(node: ts.Node | undefined): number {
    if (node === undefined || ts.isTypeNode(node)) return 0;
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return 1;
    if (ts.isForStatement(node)) return 1 + this.of(node.initializer);
    if (ts.isForInStatement(node) || ts.isForOfStatement(node)) return 1 + this.of(node.expression);
    if (ts.isIterationStatement(node, false)) return 1;
    let count = isOperation(node) ? 1 : 0;
    if (ts.isNewExpression(node)) count += this.fields;
    ts.forEachChild(node, (child) => void (count += this.of(child)));
    return count;
  }
}

const isOperation = (node: ts.Node): boolean =>
  (ts.isExpression(node) && !ts.isIdentifier(node) && !ts.isParenthesizedExpression(node)) || ts.isStatement(node) || ts.isBindingElement(node) || ts.isPropertyAssignment(node) || ts.isTemplateSpan(node);

function isLoopBody(node: ts.Node): node is ts.Statement {
  const { parent } = node;
  return parent !== undefined && ts.isIterationStatement(parent, false) && parent.statement === node;
}

function isFunctionBody(node: ts.Node): boolean {
  const { parent } = node;
  return parent !== undefined && ts.isFunctionLike(parent) && "body" in parent && parent.body === node;
}

const isSum = (node: ts.Node): boolean => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
const isUpdate = (operator: ts.SyntaxKind): boolean => operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken;

/**
 * Whether `x!` is an expression of its own. It is a part of an assigned place, of the call
 * of a method, which needs its object, and of an optional chain, which it does not end.
 */
function isChecked(node: ts.NonNullExpression): boolean {
  if (ts.isNonNullChain(node) || assignmentTo(node) !== null) return false;
  const called = placeIn(node.expression);
  return !(ts.isCallExpression(node.parent) && node.parent.expression === node && (ts.isPropertyAccessExpression(called) || ts.isElementAccessExpression(called)));
}

/** Whether the place has `!` around it and the assignment to it reads it: `x!++`, `x! += 1`. */
function isCheckedPlace(node: ts.Expression): boolean {
  let isAsserted = false;
  let around: ts.Node = node;
  while (ts.isNonNullExpression(around.parent) || ts.isParenthesizedExpression(around.parent)) {
    around = around.parent;
    isAsserted ||= ts.isNonNullExpression(around);
  }
  return isAsserted && assignmentTo(node) === "reads";
}

/** The expression without the parentheses and the `!` around it. */
function placeIn(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? placeIn(node.expression) : node;
}

const withoutParentheses = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) ? withoutParentheses(node.expression) : node);

/**
 * How the expression is assigned as a whole, on its own or as a part of a pattern. "reads": the
 * assignment computes with the old value. Null: it is not assigned.
 */
function assignmentTo(node: ts.Expression): "writes" | "reads" | null {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    if (parent.left !== node || kind < ts.SyntaxKind.FirstAssignment || kind > ts.SyntaxKind.LastAssignment) return null;
    switch (kind) {
      case ts.SyntaxKind.EqualsToken:
      // These test the old value for absence and compute nothing with it.
      case ts.SyntaxKind.QuestionQuestionEqualsToken:
      case ts.SyntaxKind.BarBarEqualsToken:
      case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
        return "writes";
      default:
        return "reads";
    }
  }
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return isUpdate(parent.operator) ? "reads" : null;
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === node ? "writes" : null;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node ? assignmentTo(parent.parent) : null;
  if (ts.isSpreadAssignment(parent)) return assignmentTo(parent.parent);
  if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)) return assignmentTo(parent);
  return null;
}
