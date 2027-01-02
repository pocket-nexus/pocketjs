// Number types.
//
// Arithmetic has the type `number` for the checker, so the types of numbers are found
// here, from the operands up. A constant built from number literals takes the type its
// position asks for, and `f64` or `i32` where nothing does. Every other number has one
// type, and a conversion is written by the author: `f32(x)`.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { integerFits } from "../../hir/verify-coerce.ts";
import type { TyId } from "../../support/ids.ts";
import { skipWrappers } from "../../syntax/ts-util.ts";
import { isInteger, isNumeric, type TyOf } from "../../types/ty.ts";
import type { FnContext } from "./context.ts";
import { isAggregateSyntax, isInert, isTextType, presentType } from "./exprs-kit.ts";

/** The value of an expression built from number literals, computed as JavaScript computes it. */
export interface Constant {
  readonly value: number;
  /** The value without rounding, for a whole number: an `i64` holds more digits than a double. */
  readonly exact: bigint | null;
  /** The type without a position: `f64` for a number written with a fraction, an exponent or `/`. */
  readonly natural: "i32" | "u32" | "f64";
  /** The result of a bitwise operator: a negative value stands for the bits of an unsigned type. */
  readonly isBits: boolean;
}

/** Null for an expression with a part that is no number literal. */
export function constantOf(node: ts.Expression): Constant | null {
  if (ts.isParenthesizedExpression(node)) return constantOf(node.expression);
  if (ts.isNumericLiteral(node)) return literalConstant(node);
  if (ts.isPrefixUnaryExpression(node)) {
    const operand = constantOf(node.operand);
    if (operand === null) return null;
    if (node.operator === ts.SyntaxKind.PlusToken) return operand;
    if (node.operator === ts.SyntaxKind.MinusToken) return { ...operand, value: -operand.value, exact: operand.exact === null ? null : -operand.exact, natural: operand.natural === "u32" ? "i32" : operand.natural, isBits: false };
    return node.operator === ts.SyntaxKind.TildeToken ? bits(~operand.value, "i32") : null;
  }
  if (!ts.isBinaryExpression(node)) return null;
  // A chain `a + b + c` nests to the left and is asked at each of its operators: its last term answers without a walk.
  const right = constantOf(node.right);
  const left = right === null ? null : constantOf(node.left);
  return left === null || right === null ? null : fold(node.operatorToken.kind, left, right);
}

function literalConstant(node: ts.NumericLiteral): Constant {
  // `text` is the value in decimal, also for `0xff` and `1_000`.
  const value = Number(node.text);
  const source = node.getText();
  const isFloat = isWrittenAsFloat(source);
  // `text` of a large number is in exponent form; the source has all digits.
  const exact = !Number.isInteger(value) ? null : isFloat ? BigInt(value) : BigInt(source.replaceAll("_", ""));
  return { value, exact, natural: isFloat ? "f64" : "i32", isBits: false };
}

function fold(operator: ts.SyntaxKind, a: Constant, b: Constant): Constant | null {
  const number = (value: number, exact: ((a: bigint, b: bigint) => bigint) | null): Constant => ({
    value,
    exact: exact !== null && a.exact !== null && b.exact !== null ? exact(a.exact, b.exact) : Number.isInteger(value) ? BigInt(value) : null,
    natural: a.natural === "f64" || b.natural === "f64" ? "f64" : a.natural === "u32" || b.natural === "u32" ? "u32" : "i32",
    isBits: false,
  });
  switch (operator) {
    case ts.SyntaxKind.PlusToken:
      return number(a.value + b.value, (x, y) => x + y);
    case ts.SyntaxKind.MinusToken:
      return number(a.value - b.value, (x, y) => x - y);
    case ts.SyntaxKind.AsteriskToken:
      return number(a.value * b.value, (x, y) => x * y);
    case ts.SyntaxKind.PercentToken:
      return number(a.value % b.value, null);
    case ts.SyntaxKind.SlashToken:
      return { ...number(a.value / b.value, null), natural: "f64" };
    case ts.SyntaxKind.AsteriskAsteriskToken:
      return { ...number(a.value ** b.value, null), natural: "f64" };
    case ts.SyntaxKind.AmpersandToken:
      return bits(a.value & b.value, "i32");
    case ts.SyntaxKind.BarToken:
      return bits(a.value | b.value, "i32");
    case ts.SyntaxKind.CaretToken:
      return bits(a.value ^ b.value, "i32");
    case ts.SyntaxKind.LessThanLessThanToken:
      return bits(a.value << b.value, "i32");
    case ts.SyntaxKind.GreaterThanGreaterThanToken:
      return bits(a.value >> b.value, "i32");
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
      return bits(a.value >>> b.value, "u32");
    default:
      // The value of any other operator is no constant.
      return null;
  }
}

function bits(value: number, natural: "i32" | "u32"): Constant {
  return { value, exact: BigInt(value), natural, isBits: true };
}

function isWrittenAsFloat(source: string): boolean {
  const text = source.toLowerCase();
  const hasPrefix = text.startsWith("0x") || text.startsWith("0b") || text.startsWith("0o");
  return !hasPrefix && (text.includes(".") || text.includes("e"));
}

// ------------------------------------------------------------------------------------
// A constant at a type
// ------------------------------------------------------------------------------------

/** The number type a constant can take in a position of type `expected`, also below an option or a newtype. Null for any other type. */
function adoptable(cx: FnContext, expected: TyId | null): TyId | null {
  if (expected === null) return null;
  const { types } = cx;
  const ty = types.get(expected);
  if (ty.kind === "option") return adoptable(cx, ty.inner);
  if (isNumeric(ty)) return expected;
  return ty.kind === "newtype" && isNumeric(types.get(types.newtype(ty.def).base)) ? expected : null;
}

/** A constant takes the number type its position asks for. */
export function lowerConstant(cx: FnContext, node: ts.Expression, constant: Constant, expected: TyId | null): HirExpr {
  const { hir, types } = cx;
  const span = cx.span(node);
  const members = expected === null ? null : types.get(presentType(cx, expected));
  // `1 | 2 | 3`, or a numeric enum: the literal is the member with the value.
  if (members?.kind === "enum" && types.enumDef(members.def).variants.includes(constant.value)) return hir.enumLit(members.def, constant.value, span);
  const ty = adoptable(cx, expected) ?? types[constant.natural];
  const literal = constantAs(cx, constant, ty, span);
  if (literal !== null) return literal;
  const name = cx.program.typeText(ty);
  if (constant.exact === null) {
    cx.error("MT2006", node, `${node.getText()} has a fraction and the type here is ${name}`, { help: "write a whole number, or use a float type" });
  } else {
    cx.error("MT2006", node, `${node.getText()} is outside the range of ${name}`, { help: "write a smaller number, or use a wider type" });
  }
  return cx.poisoned(node);
}

export function lowerNumber(cx: FnContext, node: ts.NumericLiteral, expected: TyId | null): HirExpr {
  return lowerConstant(cx, node, literalConstant(node), expected);
}

/** The constant as a literal of a number type, or null when the type does not have the value. */
export function constantAs(cx: FnContext, { value, exact, isBits }: Constant, ty: TyId, span: HirExpr["span"]): HirExpr | null {
  const { hir, types } = cx;
  const found = types.get(ty);
  const target = found.kind === "newtype" ? types.get(types.newtype(found.def).base) : found;
  if (!isInteger(target)) return hir.float(value, ty, span);
  if (exact === null) return null;
  if (integerFits(exact, target)) return hir.int(exact, ty, span);
  const unsigned = isBits && exact < 0n ? unsignedBits(target) : null;
  return unsigned === null ? null : hir.int(BigInt.asUintN(unsigned, exact), ty, span);
}

function unsignedBits(ty: TyOf<"int" | "usize">): number | null {
  if (ty.kind === "usize") return 32;
  return ty.signed ? null : ty.bits;
}

/** The constant a literal node holds. Null for a node that is no number. */
export function constantOfLiteral(cx: FnContext, expr: HirExpr): Constant | null {
  if (expr.kind !== "literal") return null;
  const { value } = expr;
  if (value.kind === "float") return { value: value.value, exact: Number.isInteger(value.value) ? BigInt(value.value) : null, natural: "f64", isBits: false };
  if (value.kind !== "int") return null;
  return { value: Number(value.value), exact: value.value, natural: expr.ty === cx.types.u32 ? "u32" : "i32", isBits: false };
}

// ------------------------------------------------------------------------------------
// Operands
// ------------------------------------------------------------------------------------

/**
 * Whether the type of a number is open until its position decides it: a constant, or a
 * choice between constants. An operator lowers its other operand first.
 */
export function isOpenNumber(node: ts.Expression): boolean {
  return openConstants(node) !== null;
}

/**
 * The type open numbers have among themselves, where the position asks for none: `f64` when
 * one of them is written with a fraction. Null when one of the nodes is no open number.
 */
export function openType(cx: FnContext, nodes: readonly ts.Expression[]): TyId | null {
  const all = nodes.map(openConstants);
  if (all.length === 0 || all.includes(null)) return null;
  const naturals = all.flatMap((constants) => constants ?? []).map(({ natural }) => natural);
  return cx.types[naturals.includes("f64") ? "f64" : naturals.includes("u32") ? "u32" : "i32"];
}

/**
 * The type that `node`, an operand without a type of its own, takes from a value of type `ty`
 * beside it. Null for an operand that has a type, and where `ty` has no such literal: in a
 * position of type `boolean` the operand would be tested.
 */
export function hintFrom(cx: FnContext, ty: TyId, node: ts.Expression): TyId | null {
  const { types } = cx;
  const found = types.get(ty);
  if (found.kind === "option") return hintFrom(cx, found.inner, node);
  if (isOpenNumber(node)) return adoptable(cx, ty) !== null || (found.kind === "enum" && types.enumDef(found.def).variants.some((variant) => typeof variant === "number")) ? ty : null;
  if (isAggregateSyntax(node)) return found.kind === "bool" || found.kind === "unit" || found.kind === "null" || found.kind === "error" ? null : ty;
  return ts.isStringLiteralLike(skipWrappers(node)) && isTextType(cx, ty) ? ty : null;
}

const INT32: TyOf<"int"> = { kind: "int", bits: 32, signed: true };

/** The constants an open number can be. Null for any other expression. */
function openConstants(node: ts.Expression): readonly Constant[] | null {
  const constant = constantOf(node);
  if (constant !== null) return [constant];
  const inner = skipWrappers(node);
  if (inner !== node) return ts.isAsExpression(node) ? null : openConstants(inner);
  if (!ts.isConditionalExpression(node)) return null;
  const [a, b] = [openConstants(node.whenTrue), openConstants(node.whenFalse)];
  return a === null || b === null ? null : [...a, ...b];
}

/** The value as a number: what a newtype such as `Px` measures, and the value of an enum member. Null for a value that is no number. */
export function toNumber(cx: FnContext, value: HirExpr): HirExpr | null {
  const { types, hir } = cx;
  const ty = types.get(value.ty);
  if (isNumeric(ty)) return value;
  if (ty.kind === "newtype") return toNumber(cx, hir.coerce("newtype-unwrap", value, types.newtype(ty.def).base));
  if (ty.kind === "enum" && types.enumDef(ty.def).variants.every((variant) => typeof variant === "number" && Number.isInteger(variant))) {
    return hir.coerce("enum-to-int", value, types.i32);
  }
  return literalsAs(cx, value, types.f64);
}

/**
 * A value of a literal number type, or of a union of them, at the number type `to`. Like the
 * literal it stands for it has no number type a position could disagree with:
 * `elapsed + HOLD.repeat` with `repeat: 0.085`. Null when `to` does not have one of the values,
 * and for a value of any other type.
 */
export function literalsAs(cx: FnContext, value: HirExpr, to: TyId): HirExpr | null {
  const { types, hir } = cx;
  const { span } = value;
  const ty = types.get(value.ty);
  const target = types.get(to);
  if (ty.kind !== "enum" || !isNumeric(target)) return null;
  const members = types.enumDef(ty.def).variants.flatMap((variant) => {
    const exact = typeof variant === "number" && Number.isInteger(variant) ? BigInt(variant) : null;
    const literal = typeof variant === "number" ? constantAs(cx, { value: variant, exact, natural: "f64", isBits: false }, to, span) : null;
    return literal === null ? [] : [{ variant, exact, literal }];
  });
  const [first, ...others] = members;
  if (first === undefined || members.length !== types.enumDef(ty.def).variants.length) return null;
  if (others.length === 0) return isInert(value) ? first.literal : hir.expr("seq", { stmts: [hir.exprStmt(value)], value: first.literal }, to, span);
  if (members.every(({ exact }) => exact !== null)) {
    const isSmall = members.every(({ exact }) => exact !== null && integerFits(exact, INT32));
    const whole = hir.coerce("enum-to-int", value, target.kind === "float" ? (isSmall ? types.i32 : types.i64) : to);
    return target.kind === "float" ? hir.coerce("int-to-float", whole, to) : whole;
  }
  return cx.sequence(span, () => {
    const held = cx.temp(value, "number");
    return others.reduce<HirExpr>((rest, { variant, literal }) => {
      const cond = hir.binary("eq", hir.localRef(held, span), hir.enumLit(ty.def, variant, span), span);
      return hir.expr("cond", { cond, then: literal, else: rest }, to, span);
    }, first.literal);
  });
}

/** Two operands, where one of a literal number type has the number type of the other. */
export function besideLiterals(cx: FnContext, a: HirExpr, b: HirExpr): readonly [HirExpr, HirExpr] {
  const at = (value: HirExpr, other: HirExpr): HirExpr => {
    const ty = cx.types.get(other.ty);
    return literalsAs(cx, value, ty.kind === "newtype" ? cx.types.newtype(ty.def).base : other.ty) ?? value;
  };
  return [at(a, b), at(b, a)];
}

/** The one of two number types to convert to: a float holds more values than an integer, and more bits hold more than fewer. */
export function widerOf({ types }: FnContext, a: TyId, b: TyId): TyId {
  const rank = (id: TyId): number => {
    const ty = types.get(id);
    return ty.kind === "float" ? 100 + ty.bits : ty.kind === "int" ? ty.bits : 0;
  };
  return rank(b) > rank(a) ? b : a;
}

/** Reports two number types that meet. `wanted` is the one the author converts to. */
export function reportMismatch(cx: FnContext, at: ts.Node, message: string, wanted: TyId): HirExpr {
  const { types, program } = cx;
  const ty = types.get(wanted);
  const name = program.typeText(ty.kind === "newtype" ? types.newtype(ty.def).base : wanted);
  cx.error("MT2007", at, message, { help: `convert one of them: \`${name}(…)\`` });
  return cx.poisoned(at);
}

/** An integer as `f64`, for an operation JavaScript computes in floats. A float stays as it is. */
export function toFloat(cx: FnContext, value: HirExpr): HirExpr {
  return isInteger(cx.types.get(value.ty)) ? cx.hir.coerce("int-to-float", value, cx.types.f64) : value;
}
