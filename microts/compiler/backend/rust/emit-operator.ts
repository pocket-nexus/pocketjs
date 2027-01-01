// Operators and numeric casts. Integer arithmetic is written with the wrapping methods:
// the operators of Rust stop a debug build on overflow and a release build wraps.

import { unreachable } from "../../support/assert.ts";
import type { MirBinaryOp, Operand, Rvalue } from "../../mir/nodes.ts";
import { operandType } from "../../mir/place.ts";
import type { LiteralValue } from "../../types/keys.ts";
import { expectKind, isInteger, type Ty, type TyOf } from "../../types/ty.ts";
import type { BinaryOp, Expr } from "./ast.ts";
import { array, binary, cast, index, lit, method, neg, not, ty as rust } from "./build.ts";
import { enumIntegers } from "./emit-nominal.ts";
import type { Operands } from "./emit-place.ts";
import type { FnScope } from "./emit-scope.ts";
import { scalarType } from "./runtime-abi.ts";

type Of<K extends Rvalue["kind"]> = Extract<Rvalue, { readonly kind: K }>;
type Integer = TyOf<"int" | "usize">;

export function unaryExpr(scope: FnScope, operands: Operands, { op, value }: Of<"unary">): Expr {
  const ty = scope.cx.types.get(operandType(value));
  switch (op) {
    case "not":
    case "bitNot":
      return not(operands.value(value, op === "not" ? "typed" : "receiver"));
    case "neg":
      return isInteger(ty) ? method(operands.value(value, "receiver"), "wrapping_neg") : neg(operands.value(value));
    default:
      return unreachable(op, "unary operator");
  }
}

export function binaryExpr(scope: FnScope, operands: Operands, { op, left, right }: Of<"binary">): Expr {
  const ty = scope.cx.types.get(operandType(left));
  if (isInteger(ty)) return integerExpr(scope, operands, op, left, right, ty);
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

const ORDER = { lt: "<", le: "<=", gt: ">", ge: ">=" } as const;

function integerExpr(scope: FnScope, operands: Operands, op: MirBinaryOp, left: Operand, right: Operand, ty: Integer): Expr {
  const wrapping = (name: string) => method(operands.value(left, "receiver"), name, operands.value(right));
  // Two constants without a type would be of the type `i32`.
  const plain = (rustOp: BinaryOp) => binary(operands.value(left, "free"), rustOp, operands.value(right, right.kind === "const" && left.kind !== "const" ? "typed" : "free"));
  switch (op) {
    case "add":
      return wrapping("wrapping_add");
    case "sub":
      return wrapping("wrapping_sub");
    case "mul":
      return wrapping("wrapping_mul");
    case "shl":
      return method(operands.value(left, "receiver"), "wrapping_shl", shiftCount(operands, right, ty));
    case "shr":
      return method(operands.value(left, "receiver"), "wrapping_shr", shiftCount(operands, right, ty));
    case "ushr": {
      const signed = ty.kind === "int" && ty.signed;
      if (!signed) return method(operands.value(left, "receiver"), "wrapping_shr", shiftCount(operands, right, ty));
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
    return ascending ? position : index(array(...ranks.map((value) => lit.int(value))), position);
  };
  return binary(rank(left), op, rank(right));
}

function precedes(a: LiteralValue, b: LiteralValue): boolean {
  return a < b;
}

/**
 * `as` between integers keeps the low bits, and from a float truncates and saturates. A
 * `usize` counts as a 32-bit integer, whatever the target's is: the program behaves the
 * same on every target.
 */
export function castExpr(scope: FnScope, operands: Operands, { value, to }: Of<"cast">): Expr {
  const { types } = scope.cx;
  const from = types.get(operandType(value));
  const target = types.get(to);
  const given = operands.value(value, "receiver");
  if (operandType(value) === to) return given;
  return target.kind === "usize" && !fitsU32(from) ? cast(cast(given, rust.u32), rust.usize) : cast(given, scalarType(target));
}

function fitsU32(ty: Ty): boolean {
  return ty.kind === "int" && !ty.signed && ty.bits <= 32;
}
