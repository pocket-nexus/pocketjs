// Unary and binary operators, comparisons and text.
import ts from "typescript";
import type { HirArithOp, HirCompareOp, HirExpr, HirTemplatePart } from "../../hir/nodes.ts";
import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import { isInteger } from "../../types/ty.ts";
import type { FnContext } from "./context.ts";
import { lowerCondition } from "./conditions.ts";
import { lowerExpr, synth } from "./dispatch.ts";
import { lowerAssignment, lowerUpdate } from "./exprs-assign.ts";
import { lowerEquality } from "./exprs-equality.ts";
import { intrinsic, isNumberType, isTextType, negate, queryOf, skipParens, toText } from "./exprs-kit.ts";
import { lowerLogical } from "./exprs-logical.ts";
import { lowerWide } from "./exprs.ts";
import { narrowTo } from "./narrow.ts";
import { besideLiterals, constantOf, isOpenNumber, lowerConstant, openType, reportMismatch, toFloat, toNumber, widerOf } from "./numeric.ts";
import { besideIntegers, roundedTo } from "./rounding.ts";

/** An arithmetic operator as the source writes it. */
export type Arithmetic = "+" | "-" | "*" | "/" | "%" | "**" | "&" | "|" | "^" | "<<" | ">>" | ">>>";

export function arithmeticOf(kind: ts.SyntaxKind): Arithmetic | null {
  switch (kind) {
    case ts.SyntaxKind.PlusToken:
    case ts.SyntaxKind.PlusEqualsToken:
      return "+";
    case ts.SyntaxKind.MinusToken:
    case ts.SyntaxKind.MinusEqualsToken:
      return "-";
    case ts.SyntaxKind.AsteriskToken:
    case ts.SyntaxKind.AsteriskEqualsToken:
      return "*";
    case ts.SyntaxKind.SlashToken:
    case ts.SyntaxKind.SlashEqualsToken:
      return "/";
    case ts.SyntaxKind.PercentToken:
    case ts.SyntaxKind.PercentEqualsToken:
      return "%";
    case ts.SyntaxKind.AsteriskAsteriskToken:
    case ts.SyntaxKind.AsteriskAsteriskEqualsToken:
      return "**";
    case ts.SyntaxKind.AmpersandToken:
    case ts.SyntaxKind.AmpersandEqualsToken:
      return "&";
    case ts.SyntaxKind.BarToken:
    case ts.SyntaxKind.BarEqualsToken:
      return "|";
    case ts.SyntaxKind.CaretToken:
    case ts.SyntaxKind.CaretEqualsToken:
      return "^";
    case ts.SyntaxKind.LessThanLessThanToken:
    case ts.SyntaxKind.LessThanLessThanEqualsToken:
      return "<<";
    case ts.SyntaxKind.GreaterThanGreaterThanToken:
    case ts.SyntaxKind.GreaterThanGreaterThanEqualsToken:
      return ">>";
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken:
      return ">>>";
    default:
      // A token that is no arithmetic operator.
      return null;
  }
}

export function lowerBinary(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const { kind } = node.operatorToken;
  if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) return lowerAssignment(cx, node, expected);
  switch (kind) {
    case ts.SyntaxKind.CommaToken:
      return cx.sequence(cx.span(node), () => {
        cx.emit(cx.hir.exprStmt(lowerExpr(cx, node.left, cx.types.unit)));
        return lowerExpr(cx, node.right, expected);
      });
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
      return lowerLogical(cx, node, expected);
    case ts.SyntaxKind.EqualsEqualsToken:
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return lowerEquality(cx, node);
    case ts.SyntaxKind.LessThanToken:
      return lowerOrder(cx, node, "lt");
    case ts.SyntaxKind.LessThanEqualsToken:
      return lowerOrder(cx, node, "le");
    case ts.SyntaxKind.GreaterThanToken:
      return lowerOrder(cx, node, "gt");
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return lowerOrder(cx, node, "ge");
    case ts.SyntaxKind.InstanceOfKeyword:
      return cx.unsupported(node, "`instanceof`", "give the members of a union a property that tells them apart");
    case ts.SyntaxKind.InKeyword:
      return cx.unsupported(node, "`in`", "compare the property with `undefined`, or test the discriminant of the union");
    default:
      // The operators that remain are those of `arithmeticOf`, which reports any other one as an error of the compiler.
      return lowerArithmetic(cx, node, expected);
  }
}

// ------------------------------------------------------------------------------------
// Arithmetic
// ------------------------------------------------------------------------------------

function lowerArithmetic(cx: FnContext, node: ts.BinaryExpression, expected: TyId | null): HirExpr {
  const operator = arithmeticOf(node.operatorToken.kind) ?? bug(`${ts.SyntaxKind[node.operatorToken.kind]} is no arithmetic operator`);
  if (operator === "+" && joinsText(cx, node)) return templateOf(cx, concatenated(cx, node), node);
  const constant = constantOf(node);
  if (constant !== null) return lowerConstant(cx, node, constant, expected);
  const hint = expected !== null && isNumberType(cx, expected) ? expected : null;
  const [left, right] = operands(cx, node.left, node.right, operator, hint);
  return arithmetic(cx, operator, left, right, node);
}

function isSum(node: ts.Expression): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
}

/**
 * Whether the value is a text. For `a + b` this follows from the operands: the checker finds
 * the type of a sum from all of the operands again each time it is asked.
 */
function joinsText(cx: FnContext, node: ts.Expression): boolean {
  const { textSums } = cx.program;
  const sums: ts.BinaryExpression[] = [];
  let at = skipParens(node);
  while (isSum(at) && !textSums.has(at)) {
    sums.push(at);
    at = skipParens(at.left);
  }
  let isJoined = textSums.get(at) ?? isText(cx.tsType(at));
  for (const sum of sums.reverse()) {
    isJoined = joinsText(cx, sum.right) || isJoined;
    textSums.set(sum, isJoined);
  }
  return isJoined;
}

function isText(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.StringLike) !== 0 || (type.isUnionOrIntersection() && type.types.some(isText));
}

/**
 * Two operands. One whose type is open takes the type of the other; `hint` is for two open
 * ones. They are lowered in the order that settles the types, and evaluated as written.
 */
function operands(cx: FnContext, left: ts.Expression, right: ts.Expression, operator: Arithmetic | "compare", hint: TyId | null): readonly [HirExpr, HirExpr] {
  const { types } = cx;
  const open = (node: ts.Expression, other: HirExpr): HirExpr => {
    const number = other.ty === types.error ? null : toNumber(cx, other);
    const isDivision = operator === "/" && number !== null && isInteger(types.get(number.ty));
    const wanted = isDivision ? types.f64 : (number?.ty ?? null);
    const constant = constantOf(node);
    const isBitwise = operator === "&" || operator === "|" || operator === "^";
    if (constant !== null && constant.exact === null && number !== null && wanted !== null && isInteger(types.get(wanted))) {
      const float = constant.natural === "i32" ? "f64" : constant.natural;
      cx.error("MT2006", node, `${node.getText()} has a fraction and the other operand is ${cx.program.typeText(number.ty)}`, { help: `convert the other operand: \`${float}(…)\`` });
      return cx.poisoned(node);
    }
    // `flags & ~4` asks for the bits of `~4`; in `a + ~4` it is the number -5.
    if (constant !== null) return lowerConstant(cx, node, isBitwise ? constant : { ...constant, isBits: false }, wanted);
    return lowerExpr(cx, node, wanted);
  };
  if (isOpenNumber(left) && !isOpenNumber(right)) {
    const second = lowerExpr(cx, right, null);
    return [open(left, second), second];
  }
  const first = lowerExpr(cx, left, isOpenNumber(left) ? (hint ?? openType(cx, [left, right])) : null);
  return [first, isOpenNumber(right) ? open(right, first) : lowerExpr(cx, right, null)];
}

/** One operation on two lowered operands. Reports two number types, and a type the operator does not take. */
export function arithmetic(cx: FnContext, operator: Arithmetic, a: HirExpr, b: HirExpr, at: ts.Node): HirExpr {
  const { types, hir, program } = cx;
  const span = cx.span(at);
  if (a.ty === types.error) return a;
  if (b.ty === types.error) return b;
  const typed = besideLiterals(cx, a, b);
  const [wholeA = typed[0], wholeB = typed[1]] = operator === "/" || operator === "**" ? [] : besideIntegers(cx, typed);
  const left = toNumber(cx, wholeA);
  const right = toNumber(cx, wholeB);
  if (left === null || right === null) {
    const value = left === null ? a : b;
    const { kind } = types.get(value.ty);
    const help = kind === "param" ? "write the function for one number type" : kind === "never" ? "the operand does not return: write the call as a statement of its own" : kind === "bool" ? "convert it: `Number(…)` gives 0 or 1" : undefined;
    return cx.unsupported(at, `\`${operator}\` on a value of type ${program.typeText(value.ty)}`, help);
  }
  const isWhole = isInteger(types.get(left.ty)) && isInteger(types.get(right.ty));
  if (operator === "/") {
    if (isWhole) return hir.binary("div", toFloat(cx, left), toFloat(cx, right), span);
    // The literal in `n / 2` was made a float for two integers.
    if (left.ty === types.f64 && right.ty !== left.ty && isInteger(types.get(right.ty)) && left.kind === "literal") return hir.binary("div", left, toFloat(cx, right), span);
    if (right.ty === types.f64 && right.ty !== left.ty && isInteger(types.get(left.ty)) && right.kind === "literal") return hir.binary("div", toFloat(cx, left), right, span);
    // So is a rounded number: `Math.floor(x) / n` divides whole numbers.
    if (roundedTo(cx, left, right.ty) !== null && left.ty === types.f64) return hir.binary("div", left, toFloat(cx, right), span);
    if (roundedTo(cx, right, left.ty) !== null && right.ty === types.f64) return hir.binary("div", toFloat(cx, left), right, span);
  }
  if (left.ty !== right.ty) {
    return reportMismatch(cx, at, `the operands of \`${operator}\` are ${program.typeText(left.ty)} and ${program.typeText(right.ty)}`, widerOf(cx, left.ty, right.ty));
  }
  const problem = applies(cx, operator, left.ty, right, at);
  if (problem !== null) return problem;
  if (operator === "%" && isWhole) return intrinsic(cx, "num.imod", [left, right], left.ty, span);
  if (operator === "**") return intrinsic(cx, "math.pow", [left, right], left.ty, span);
  return hir.binary(operationOf(operator), left, right, span);
}

/** Whether the operator has a meaning for the number type; the report when it has none. */
export function applies(cx: FnContext, operator: Arithmetic, ty: TyId, right: HirExpr, at: ts.Node): HirExpr | null {
  const number = cx.types.get(ty);
  const name = cx.program.typeText(ty);
  switch (operator) {
    case "**":
      if (number.kind === "float") return null;
      cx.error("MT2012", at, `\`**\` takes floats, and the operands are ${name}`, { help: "convert them, as in `f64(x) ** 2`, or multiply" });
      return cx.poisoned(at);
    case "&":
    case "|":
    case "^":
    case "<<":
    case ">>":
    case ">>>":
      if (!isInteger(number)) {
        cx.error("MT2012", at, `\`${operator}\` takes integers, and the operands are ${name}`, { help: "convert them: `i32(…)`" });
        return cx.poisoned(at);
      }
      if ((operator === "<<" || operator === ">>" || operator === ">>>") && !isCount(cx, operator, ty, right, at)) return cx.poisoned(at);
      if (operator !== ">>>" || number.kind === "usize" || !number.signed) return null;
      cx.error("MT2015", at, `\`>>>\` yields an unsigned number, and the left operand is ${name}`, { help: "convert it, as in `u32(x) >>> 1`, or use `>>`" });
      return cx.poisoned(at);
    case "+":
    case "-":
    case "*":
    case "/":
    case "%":
      return null;
    default:
      return unreachable(operator, "operator");
  }
}

/**
 * Whether a count the source writes is below the width of the operand: a shift takes its
 * count modulo the width, and JavaScript takes every width for 32. Reports one that is not.
 */
function isCount(cx: FnContext, operator: Arithmetic, ty: TyId, count: HirExpr, at: ts.Node): boolean {
  const number = cx.types.get(ty);
  const width = number.kind === "int" ? number.bits : 32;
  if (count.kind !== "literal" || count.value.kind !== "int" || count.value.value < BigInt(width)) return true;
  const isSigned = number.kind === "int" && number.signed;
  const wide = count.value.value >= 64n ? null : count.value.value >= 32n ? (isSigned ? "i64" : "u64") : operator === "<<" || isSigned ? "i32" : "u32";
  const operand = ts.isBinaryExpression(at) ? at.left.getText() : "x";
  cx.error("MT2012", at, `a shift by ${count.value.value} of a value of type ${cx.program.typeText(ty)}, which has ${width} bits`, {
    help: wide === null ? `write a count below ${width}` : `convert the operand first: \`${wide}(${operand}) ${operator} ${count.value.value}\``,
  });
  return false;
}

export function operationOf(operator: Exclude<Arithmetic, "**">): HirArithOp {
  switch (operator) {
    case "+":
      return "add";
    case "-":
      return "sub";
    case "*":
      return "mul";
    case "/":
      return "div";
    case "%":
      return "rem";
    case "&":
      return "bitAnd";
    case "|":
      return "bitOr";
    case "^":
      return "bitXor";
    case "<<":
      return "shl";
    case ">>":
      return "shr";
    case ">>>":
      return "ushr";
    default:
      return unreachable(operator, "operator");
  }
}

// ------------------------------------------------------------------------------------
// Order
// ------------------------------------------------------------------------------------

function lowerOrder(cx: FnContext, node: ts.BinaryExpression, op: HirCompareOp): HirExpr {
  const { types, hir, program } = cx;
  const [a, b] = operands(cx, node.left, node.right, "compare", null);
  if (a.ty === types.error) return a;
  if (b.ty === types.error) return b;
  const sign = ts.tokenToString(node.operatorToken.kind) ?? "";
  if (isTextType(cx, a.ty) && isTextType(cx, b.ty)) return hir.binary(op, toText(cx, a), toText(cx, b), cx.span(node));
  const [wholeA = a, wholeB = b] = besideIntegers(cx, besideLiterals(cx, a, b));
  const left = toNumber(cx, wholeA);
  const right = toNumber(cx, wholeB);
  if (left === null || right === null) {
    const isParam = a.ty === b.ty && queryOf(cx).isOrdered(a.ty);
    return isParam ? hir.binary(op, a, b, cx.span(node)) : cx.unsupported(node, `\`${sign}\` on values of type ${program.typeText((left === null ? a : b).ty)}`, "compare numbers or strings");
  }
  if (left.ty === right.ty) return hir.binary(op, left, right, cx.span(node));
  return reportMismatch(cx, node, `the operands of \`${sign}\` are ${program.typeText(left.ty)} and ${program.typeText(right.ty)}`, widerOf(cx, left.ty, right.ty));
}

// ------------------------------------------------------------------------------------
// Unary operators
// ------------------------------------------------------------------------------------

export function lowerPrefix(cx: FnContext, node: ts.PrefixUnaryExpression, expected: TyId | null): HirExpr {
  const { types, hir, program } = cx;
  const { operator, operand } = node;
  const span = cx.span(node);
  if (operator === ts.SyntaxKind.ExclamationToken) return negate(cx, lowerCondition(cx, operand));
  if (operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken) return lowerUpdate(cx, node, expected);
  const constant = constantOf(node);
  if (constant !== null) return lowerConstant(cx, node, constant, expected);
  const value = lowerExpr(cx, operand, isOpenNumber(operand) ? expected : null);
  if (value.ty === types.error) return value;
  const number = toNumber(cx, value);
  if (operator === ts.SyntaxKind.PlusToken) {
    if (number !== null) return number;
    if (isTextType(cx, value.ty)) return intrinsic(cx, "num.fromString", [toText(cx, value)], types.f64, span);
    return cx.unsupported(node, `\`+\` before a value of type ${program.typeText(value.ty)}`, types.get(value.ty).kind === "bool" ? "convert it: `Number(…)` gives 0 or 1" : "compare the value, or convert it where it is made");
  }
  const sign = operator === ts.SyntaxKind.MinusToken ? "-" : "~";
  if (number === null) return cx.unsupported(node, `\`${sign}\` on a value of type ${program.typeText(value.ty)}`);
  if (sign === "-") return hir.unary("neg", number, span);
  if (isInteger(types.get(number.ty))) return hir.unary("bitNot", number, span);
  cx.error("MT2012", node, `\`~\` takes an integer, and the operand is ${program.typeText(number.ty)}`, { help: "convert it: `i32(…)`" });
  return cx.poisoned(node);
}

export function lowerPostfix(cx: FnContext, node: ts.PostfixUnaryExpression, expected: TyId | null): HirExpr {
  return lowerUpdate(cx, node, expected);
}

// ------------------------------------------------------------------------------------
// Text
// ------------------------------------------------------------------------------------

export function lowerTemplate(cx: FnContext, node: ts.TemplateExpression): HirExpr {
  const text = (value: string): HirTemplatePart => ({ kind: "text", value });
  const parts = node.templateSpans.flatMap(({ expression, literal }) => [...textParts(cx, partValue(cx, expression), expression), text(literal.text)]);
  return templateOf(cx, [text(node.head.text), ...parts], node);
}

/**
 * A part has the type that control flow leaves where no code can make that untrue. Anywhere
 * else an absent value is written as `undefined`, so the part keeps its declared type unless
 * that has no text form.
 */
function partValue(cx: FnContext, node: ts.Expression): HirExpr {
  const value = isOpenNumber(node) ? synth(cx, node) : lowerWide(cx, node);
  const holds = cx.program.settled.isSettled(node) && cx.claims.proofAt(node) === "flow";
  return !holds && queryOf(cx).isDisplayable(value.ty) ? value : narrowTo(cx, value, cx.tsType(node), node);
}

/** The operands of `a + b + c`, which is one text. A sum of numbers inside it is a part. */
function concatenated(cx: FnContext, node: ts.Expression): readonly HirTemplatePart[] {
  const inner = skipParens(node);
  return isSum(inner) && joinsText(cx, inner) ? [...concatenated(cx, inner.left), ...concatenated(cx, inner.right)] : textParts(cx, partValue(cx, inner), inner);
}

/** A value as parts of a template: constant text and nested templates are merged. Reports a value without a text form. */
export function textParts(cx: FnContext, value: HirExpr, at: ts.Node): readonly HirTemplatePart[] {
  if (value.kind === "literal" && value.value.kind === "str") return [{ kind: "text", value: value.value.value }];
  if (value.kind === "template") return value.parts;
  return [{ kind: "expr", value: displayed(cx, value, at) }];
}

/** The value with a type that has a text form. */
export function displayed(cx: FnContext, value: HirExpr, at: ts.Node): HirExpr {
  const { types, hir, program } = cx;
  const ty = types.get(value.ty);
  if (ty.kind === "never") return hir.coerce("from-never", value, types.str);
  if (ty.kind === "cap") return displayed(cx, hir.coerce("cap-to-plain", value, ty.inner), at);
  if (ty.kind === "newtype") {
    const { base, unit } = types.newtype(ty.def);
    // A colour and a style are stored as numbers that the source does not show.
    if (unit !== "color" && unit !== "style") return displayed(cx, hir.coerce("newtype-unwrap", value, base), at);
  }
  if (queryOf(cx).isDisplayable(value.ty)) return value;
  cx.error("MT2013", at, `a value of type ${program.typeText(value.ty)} has no text form`, { help: "write the properties it consists of" });
  return cx.poisoned(at);
}

/** One `template` node, or the text alone when every part is constant. */
export function templateOf(cx: FnContext, parts: readonly HirTemplatePart[], at: ts.Node): HirExpr {
  const merged: HirTemplatePart[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (part.kind === "text" && part.value === "") continue;
    if (part.kind === "text" && last?.kind === "text") merged[merged.length - 1] = { kind: "text", value: last.value + part.value };
    else merged.push(part);
  }
  const [only] = merged;
  const span = cx.span(at);
  if (only === undefined) return cx.hir.str("", span);
  const failed = merged.find((part) => part.kind === "expr" && part.value.ty === cx.types.error);
  if (failed?.kind === "expr") return failed.value;
  if (merged.length > 1) return cx.hir.template(merged, span);
  if (only.kind === "text") return cx.hir.str(only.value, span);
  return only.value.ty === cx.types.str ? only.value : cx.hir.template(merged, span);
}
