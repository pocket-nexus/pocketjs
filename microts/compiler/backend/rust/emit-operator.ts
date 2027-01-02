// Operators and numeric casts. Integer arithmetic is written with the wrapping methods:
// the operators of Rust stop a debug build on overflow and a release build wraps.

import { unreachable } from "../../support/assert.ts";
import type { MirBinaryOp, Operand, Rvalue } from "../../mir/nodes.ts";
import { operandType } from "../../mir/place.ts";
import type { LiteralValue } from "../../types/keys.ts";
import { expectKind, isInteger, type Ty, type TyOf } from "../../types/ty.ts";
import type { BinaryOp, Expr } from "./ast.ts";
import { array, binary, cast, index, lit, neg, not, ty as rust } from "./build.ts";
import { enumIntegers } from "./emit-nominal.ts";
import type { Operands } from "./emit-place.ts";
import type { FnScope } from "./emit-scope.ts";
import { castTo, scalarType } from "./runtime-abi.ts";
import { method, type RustMethod } from "./rust-methods.ts";

type Of<K extends Rvalue["kind"]> = Extract<Rvalue, { readonly kind: K }>;
type Integer = TyOf<"int" | "usize">;

export function unaryExpr(scope: FnScope, operands: Operands, { op, value }: Of<"unary">): Expr {
  const ty = scope.cx.types.get(operandType(value));
  switch (op) {
    case "not":
      return not(operands.value(value));
    case "bitNot":
      return inWidth(ty, not(operands.value(value, "receiver")));
    case "neg":
      return isInteger(ty) ? inWidth(ty, method(operands.value(value, "receiver"), "wrapping_neg")) : neg(operands.value(value));
    default:
      return unreachable(op, "unary operator");
  }
}

export function binaryExpr(scope: FnScope, operands: Operands, { op, left, right }: Of<"binary">): Expr {
  const ty = scope.cx.types.get(operandType(left));
  if (isInteger(ty)) return integerExpr(scope, operands, op, left, right, ty);
  if (ty.kind === "bool" && (op === "eq" || op === "ne")) {
    const compared = comparedWithBoolean(operands, op, left, right) ?? comparedWithBoolean(operands, op, right, left);
    if (compared !== null) return compared;
  }
  const plain = (rustOp: BinaryOp) => binary(operands.value(left, "free"), rustOp, operands.value(right, "free"));
  switch (op) {
    case "add":
      return plain("+");
    case "sub":
      return plain("-");
    case "mul":
      return plain("*");
    case "div":
      return plain("/");
    case "rem":
      return plain("%");
    case "eq":
      return plain("==");
    case "ne":
      return plain("!=");
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return ty.kind === "enum" ? enumOrder(scope, operands, ORDER[op], left, right) : plain(ORDER[op]);
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
      return scope.fail(`"${op}" of values that are no integers`);
    default:
      return unreachable(op, "binary operator");
  }
}

/** A condition that is compared with a boolean is the condition or its negation. */
function comparedWithBoolean(operands: Operands, op: "eq" | "ne", condition: Operand, constant: Operand): Expr | null {
  if (constant.kind !== "const" || constant.value.kind !== "bool") return null;
  const value = operands.value(condition);
  return constant.value.value === (op === "eq") ? value : not(value);
}

/** The comparison with its operands exchanged. */
const MIRRORED: Partial<Record<BinaryOp, BinaryOp>> = { "==": "==", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };

const ORDER = { lt: "<", le: "<=", gt: ">", ge: ">=" } as const;

function integerExpr(scope: FnScope, operands: Operands, op: MirBinaryOp, left: Operand, right: Operand, ty: Integer): Expr {
  const wrapping = (name: RustMethod) => inWidth(ty, method(operands.value(left, "receiver"), name, operands.value(right)));
  const shifted = (name: RustMethod) => {
    const value = operands.value(left, "receiver");
    const count = shiftCount(operands, right, ty);
    return ty.kind === "usize" ? cast(method(cast(value, rust.u32), name, count), rust.usize) : method(value, name, count);
  };
  // Of two constants without a type each would be an `i32`. Any other operand gives the type of both.
  const form = left.kind === "const" && right.kind === "const" ? "free" : "typed";
  const plain = (rustOp: BinaryOp) => {
    // The constant stands on the right.
    const swapped = left.kind === "const" && right.kind !== "const" ? MIRRORED[rustOp] : undefined;
    const result = swapped === undefined ? binary(operands.value(left, form), rustOp, operands.value(right, form)) : binary(operands.value(right, form), swapped, operands.value(left, form));
    scope.facts.ordered.add(result);
    return result;
  };
  switch (op) {
    case "add":
      return wrapping("wrapping_add");
    case "sub":
      return wrapping("wrapping_sub");
    case "mul":
      return wrapping("wrapping_mul");
    case "shl":
      return shifted("wrapping_shl");
    case "shr":
      return shifted("wrapping_shr");
    case "ushr": {
      if (ty.kind === "usize" || !ty.signed) return shifted("wrapping_shr");
      const bits = cast(operands.value(left, "receiver"), rust[`u${ty.bits}`]);
      return cast(method(bits, "wrapping_shr", shiftCount(operands, right, ty)), rust[`i${ty.bits}`]);
    }
    case "bitAnd":
      return plain("&");
    case "bitOr":
      return plain("|");
    case "bitXor":
      return plain("^");
    case "eq":
      return plain("==");
    case "ne":
      return plain("!=");
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return plain(ORDER[op]);
    case "div":
    case "rem":
      return scope.fail(`"${op}" of integers, which is a runtime operation`);
    default:
      return unreachable(op, "binary operator");
  }
}

/** The low 32 bits of a `usize`, which are its value on a target whose `usize` is wider. */
function inWidth(ty: Ty, value: Expr): Expr {
  return ty.kind === "usize" ? castTo(value, ty) : value;
}

/** The methods take the count modulo the width of the value, so the low 32 bits of a count decide. */
function shiftCount(operands: Operands, count: Operand, ty: Integer): Expr {
  if (count.kind === "const" && count.value.kind === "int") return lit.int(BigInt.asUintN(32, count.value.value));
  const value = operands.value(count, "receiver");
  return ty.kind === "int" && ty.bits === 32 && !ty.signed ? value : cast(value, rust.u32);
}

/**
 * The order of two literals of one kind, decided at compile time: the variants in
 * ascending order of their values are ranked, and the ranks are compared. An enum of
 * integers compares its discriminants, which are the values.
 */
function enumOrder(scope: FnScope, operands: Operands, op: BinaryOp, left: Operand, right: Operand): Expr {
  const { types } = scope.cx;
  const values = types.enumDef(expectKind(types.get(operandType(left)), "enum").def).variants;
  const discriminant = (operand: Operand, ty: typeof rust.i64) => cast(operands.value(operand), ty);
  if (enumIntegers(values) !== null) return binary(discriminant(left, rust.i64), op, discriminant(right, rust.i64));
  const kinds = new Set(values.map((value) => typeof value));
  if (kinds.size > 1) return scope.fail("an order between literals of different kinds");
  // JavaScript orders strings by UTF-16 code units, as `<` of this compiler's engine does.
  const sorted = [...values].sort((a, b) => (precedes(a, b) ? -1 : precedes(b, a) ? 1 : 0));
  const ranks = values.map((value) => sorted.indexOf(value));
  const ascending = ranks.every((rank, i) => rank === i);
  const rank = (operand: Operand) => {
    const position = discriminant(operand, rust.usize);
    return ascending ? position : index(array(ranks.map((value) => lit.int(value))), position);
  };
  return binary(rank(left), op, rank(right));
}

function precedes(a: LiteralValue, b: LiteralValue): boolean {
  return a < b;
}

export function castExpr(scope: FnScope, operands: Operands, { value, to }: Of<"cast">): Expr {
  const { types } = scope.cx;
  const from = types.get(operandType(value));
  const target = types.get(to);
  const given = operands.value(value, "receiver");
  if (operandType(value) === to) return given;
  return fitsU32(from) ? cast(given, scalarType(target)) : castTo(given, target);
}

function fitsU32(ty: Ty): boolean {
  return ty.kind === "int" && !ty.signed && ty.bits <= 32;
}
