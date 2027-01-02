// Expressions: the table of the kinds, names, and the kinds without a file of their own.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { absentValue, canBe, retested } from "./absence.ts";
import { lowerCall, lowerNew } from "./calls.ts";
import { inferReference } from "./calls-generic.ts";
import { lowerThis } from "./classes.ts";
import { expectedFn } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { lowerExpr } from "./dispatch.ts";
import { lowerAs, lowerNonNull, lowerSatisfies } from "./exprs-assert.ts";
import { lowerDelete } from "./exprs-delete.ts";
import { lowerChain } from "./exprs-chain.ts";
import { lowerArrayLiteral } from "./exprs-array.ts";
import { isError, type NamedAccess, presentType } from "./exprs-kit.ts";
import { lowerConditional } from "./exprs-logical.ts";
import { lowerElementAccess, lowerPropertyAccess } from "./exprs-members.ts";
import { lowerObjectLiteral } from "./exprs-object.ts";
import { lowerBinary, lowerPostfix, lowerPrefix, lowerTemplate } from "./exprs-operators.ts";
import type { JsxNode } from "./hooks.ts";
import { builtinReference } from "./intrinsics.ts";
import { libraryAlternative } from "./library-help.ts";
import { lowerLambda } from "./lambdas.ts";
import { narrowReference } from "./narrow.ts";
import { lowerNumber } from "./numeric.ts";
import { type Denotation, isForeignApi, resolve, variableRef } from "./resolve.ts";
import { functionRef, signatureOf } from "./signatures.ts";
import { expression, type ExprTable, rejectedExpression } from "./table.ts";

const lowerFunctionValue = (cx: FnContext, node: ts.ArrowFunction | ts.FunctionExpression, expected: TyId | null): HirExpr =>
  lowerLambda(cx, node, expectedFn(cx, expected));

export const EXPRESSIONS: ExprTable = new Map([
  // Constants and names
  expression(ts.SyntaxKind.NumericLiteral, ts.isNumericLiteral, lowerNumber),
  expression(ts.SyntaxKind.StringLiteral, ts.isStringLiteral, lowerText),
  expression(ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.isNoSubstitutionTemplateLiteral, lowerText),
  expression(ts.SyntaxKind.TrueKeyword, ts.isExpression, (cx, node) => cx.hir.bool(true, cx.span(node))),
  expression(ts.SyntaxKind.FalseKeyword, ts.isExpression, (cx, node) => cx.hir.bool(false, cx.span(node))),
  expression(ts.SyntaxKind.NullKeyword, ts.isExpression, (cx, node, expected) => cx.hir.nullLit(expected !== null && canBe(cx, expected, "null") ? expected : cx.types.null, cx.span(node))),
  expression(ts.SyntaxKind.Identifier, ts.isIdentifier, lowerReference),
  expression(ts.SyntaxKind.ThisKeyword, ts.isExpression, lowerThis),
  expression(ts.SyntaxKind.TemplateExpression, ts.isTemplateExpression, lowerTemplate),

  // Members and calls
  expression(ts.SyntaxKind.PropertyAccessExpression, ts.isPropertyAccessExpression, (cx, node, expected) =>
    ts.isOptionalChain(node) ? lowerChain(cx, node, expected) : lowerPropertyAccess(cx, node, expected),
  ),
  expression(ts.SyntaxKind.ElementAccessExpression, ts.isElementAccessExpression, (cx, node, expected) =>
    ts.isOptionalChain(node) ? lowerChain(cx, node, expected) : lowerElementAccess(cx, node, expected),
  ),
  expression(ts.SyntaxKind.CallExpression, ts.isCallExpression, (cx, node, expected) =>
    ts.isOptionalChain(node) ? lowerChain(cx, node, expected) : lowerCall(cx, node, expected),
  ),
  expression(ts.SyntaxKind.NewExpression, ts.isNewExpression, lowerNew),

  // Operators
  expression(ts.SyntaxKind.ParenthesizedExpression, ts.isParenthesizedExpression, (cx, node, expected) => lowerExpr(cx, node.expression, expected)),
  expression(ts.SyntaxKind.BinaryExpression, ts.isBinaryExpression, lowerBinary),
  expression(ts.SyntaxKind.PrefixUnaryExpression, ts.isPrefixUnaryExpression, lowerPrefix),
  expression(ts.SyntaxKind.PostfixUnaryExpression, ts.isPostfixUnaryExpression, lowerPostfix),
  expression(ts.SyntaxKind.ConditionalExpression, ts.isConditionalExpression, lowerConditional),
  expression(ts.SyntaxKind.AsExpression, ts.isAsExpression, lowerAs),
  expression(ts.SyntaxKind.TypeAssertionExpression, ts.isTypeAssertionExpression, lowerAs),
  expression(ts.SyntaxKind.SatisfiesExpression, ts.isSatisfiesExpression, lowerSatisfies),
  expression(ts.SyntaxKind.NonNullExpression, ts.isNonNullExpression, (cx, node, expected) =>
    ts.isOptionalChain(node) ? lowerChain(cx, node, expected) : lowerNonNull(cx, node),
  ),

  // Values with parts
  expression(ts.SyntaxKind.ObjectLiteralExpression, ts.isObjectLiteralExpression, lowerObjectLiteral),
  expression(ts.SyntaxKind.ArrayLiteralExpression, ts.isArrayLiteralExpression, lowerArrayLiteral),
  expression(ts.SyntaxKind.ArrowFunction, ts.isArrowFunction, lowerFunctionValue),
  expression(ts.SyntaxKind.FunctionExpression, ts.isFunctionExpression, lowerFunctionValue),
  expression(ts.SyntaxKind.JsxElement, ts.isJsxElement, lowerJsx),
  expression(ts.SyntaxKind.JsxSelfClosingElement, ts.isJsxSelfClosingElement, lowerJsx),
  expression(ts.SyntaxKind.JsxFragment, ts.isJsxFragment, lowerJsx),

  // Rejected

  rejectedExpression(ts.SyntaxKind.BigIntLiteral, "a BigInt literal", "use a number of type `i64` or `u64`"),
  rejectedExpression(ts.SyntaxKind.RegularExpressionLiteral, "a regular expression", "use the methods of strings, such as `includes`, `indexOf` and `split`"),
  rejectedExpression(ts.SyntaxKind.TaggedTemplateExpression, "a tagged template", "call the function with arguments"),
  expression(ts.SyntaxKind.TypeOfExpression, ts.isTypeOfExpression, lowerTypeOf),
  expression(ts.SyntaxKind.DeleteExpression, ts.isDeleteExpression, lowerDelete),
  rejectedExpression(ts.SyntaxKind.AwaitExpression, "`await`", "asynchronous functions are not available in this version of the compiler"),
  rejectedExpression(ts.SyntaxKind.YieldExpression, "`yield`", "return an array, or pass each value to a callback"),
  rejectedExpression(ts.SyntaxKind.ClassExpression, "a class expression", "declare the class with a name in a module"),
  rejectedExpression(ts.SyntaxKind.MetaProperty, "`import.meta` or `new.target`", "remove the expression"),
  rejectedExpression(ts.SyntaxKind.SuperKeyword, "`super`", "write the class without a base class"),
  rejectedExpression(ts.SyntaxKind.ExpressionWithTypeArguments, "a function with type arguments as a value", "write a function that calls it: `(x) => f<T>(x)`"),
  // The array literal and the call that hold a spread, and the calls of `import`, lower these themselves.
  rejectedExpression(ts.SyntaxKind.SpreadElement, "a spread here", "write the elements"),
  rejectedExpression(ts.SyntaxKind.ImportKeyword, "`import(…)`", "import the module at the top of the file"),
  rejectedExpression(ts.SyntaxKind.PrivateIdentifier, "a test for a `#` name", "test a property of the value, or call a method"),
  rejectedExpression(ts.SyntaxKind.OmittedExpression, "an array literal with a hole", "write `undefined` at the position"),
  expression(ts.SyntaxKind.VoidExpression, ts.isVoidExpression, (cx, node) =>
    cx.sequence(cx.span(node), () => {
      cx.emit(cx.hir.exprStmt(lowerExpr(cx, node.expression, cx.types.unit)));
      return cx.hir.unitLit(cx.span(node));
    }),
  ),
]);

/**
 * An expression whose absent and excluded values the position tests itself, such as the
 * left side of `??`: a name or a member access keeps its declared type.
 */
export function lowerWide(cx: FnContext, node: ts.Expression): HirExpr {
  if (ts.isParenthesizedExpression(node)) return lowerWide(cx, node.expression);
  if (ts.isOptionalChain(node)) return retested(cx, lowerExpr(cx, node, null));
  if (ts.isIdentifier(node)) return lowerName(cx, node, resolve(cx, node), null, true);
  if (ts.isPropertyAccessExpression(node)) return lowerPropertyAccess(cx, node, null, true);
  return ts.isElementAccessExpression(node) ? lowerElementAccess(cx, node, null, true) : lowerExpr(cx, node, null);
}

/** A name or a member access as a value. */
export function lowerReference(cx: FnContext, node: ts.Identifier | ts.PropertyAccessExpression, expected: TyId | null): HirExpr {
  return ts.isIdentifier(node) ? lowerName(cx, node, resolve(cx, node), expected) : lowerPropertyAccess(cx, node, expected);
}

/** What a name denotes, as a value. `wide` leaves a variable at its declared type. */
export function lowerName(cx: FnContext, node: ts.Identifier | NamedAccess, to: Denotation, expected: TyId | null, wide = false): HirExpr {
  const { hir, types } = cx;
  const span = cx.span(node);
  switch (to.kind) {
    case "local":
    case "global": {
      const value = variableRef(cx, to, node);
      return wide ? value : narrowReference(cx, node, value, expected);
    }
    case "function":
      if (to.fn.role === "method") return cx.unsupported(node, "a method as a value", "write a function that calls the method");
      return signatureOf(to.fn, node).typeParams.length > 0 ? inferReference(cx, to.fn, node, expected) : functionRef(cx, to.fn, node);
    case "externFn":
      return hir.fnRef(to.def, span);
    case "enumMember":
      return enumMember(cx, node, to.value, expected);
    case "undefined":
      return absentValue(cx, "undefined", expected !== null && canBe(cx, expected, "undefined") ? expected : types.unit, span);
    case "wellKnown": {
      if (isForeignApi(cx, to.api, node)) return cx.poisoned(node);
      const value = cx.program.hooks?.reference(cx, node, to.api) ?? null;
      return value ?? cx.unsupported(node, `${node.getText()} as a value`, "write a function that calls it");
    }
    case "rejected":
      return cx.poisoned(node);
    case "library":
      return builtinReference(cx, node, expected) ?? cx.unsupported(node, `${node.getText()} as a value`, libraryAlternative(cx, node));
    case "class":
      return cx.unsupported(node, `the class ${node.getText()} as a value`, "create an instance with `new`, or pass a function that does");
    case "enum":
      return cx.unsupported(node, `the enum ${node.getText()} as a value`, "name one of its members");
    case "namespace":
      return cx.unsupported(node, `the module ${node.getText()} as a value`, "name one of its exports");
    case "accessor":
    case "property":
    case "typeParam":
    case "unknown":
      return builtinReference(cx, node, expected) ?? cx.unsupported(node, `${node.getText()} as a value`, libraryAlternative(cx, node));
    default:
      return unreachable(to, "denotation");
  }
}

/** A member has the type of its enum: its own type holds one value, and a variable that starts with it holds others later. */
function enumMember(cx: FnContext, node: ts.Expression, value: string | number | boolean | null, expected: TyId | null): HirExpr {
  const { types, hir, checker } = cx;
  const closed = expected === null ? null : types.get(presentType(cx, expected));
  if (value !== null && closed?.kind === "enum" && types.enumDef(closed.def).variants.includes(value)) return hir.enumLit(closed.def, value, cx.span(node));
  const ty = types.get(cx.lowerType(checker.getBaseTypeOfLiteralType(cx.tsType(node)), node));
  return value === null || ty.kind !== "enum" ? cx.poisoned(node) : hir.enumLit(ty.def, value, cx.span(node));
}

function lowerText(cx: FnContext, node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral, expected: TyId | null): HirExpr {
  const { types, hir } = cx;
  const closed = expected === null ? null : types.get(presentType(cx, expected));
  if (closed?.kind === "enum" && types.enumDef(closed.def).variants.includes(node.text)) return hir.enumLit(closed.def, node.text, cx.span(node));
  return hir.str(node.text, cx.span(node));
}

/**
 * Rejected, unless the operand has no type: that was reported where the operand was declared.
 * A comparison of it with a string is a test of its own.
 */
function lowerTypeOf(cx: FnContext, node: ts.TypeOfExpression): HirExpr {
  const operand = lowerExpr(cx, node.expression, null);
  if (isError(cx, operand)) return operand;
  return cx.unsupported(node, "`typeof`", "compare it with a string, as in `typeof x === \"undefined\"`; a union says with a discriminant property which member it holds");
}

function lowerJsx(cx: FnContext, node: JsxNode): HirExpr {
  return cx.program.hooks?.jsx(cx, node) ?? cx.unsupported(node, "JSX in a module without a framework");
}
