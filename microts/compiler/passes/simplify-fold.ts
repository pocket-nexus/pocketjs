// Constant folding of operators and casts, with the arithmetic the output has at run
// time. Null means: not folded. No operator of MIR traps; runtime operations are not
// folded, because their definition is in the runtime crate.
//
// The width of `usize` depends on the target, which the compiler does not know. An
// operation on it is folded only when a width of 32 and one of 64 bits give one result.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isInteger, type TyOf } from "../types/ty.ts";
import type { MirBinaryOp, MirConst, MirUnaryOp, Operand, Rvalue } from "../mir/nodes.ts";

type Const = Extract<Operand, { readonly kind: "const" }>;
type IntTy = TyOf<"int" | "usize">;

/** The constant an rvalue of constant operands yields. */
export function foldRvalue(types: TypeInterner, value: Rvalue): Const | null {
  switch (value.kind) {
    case "unary":
      return value.value.kind === "const" ? typed(unary(types, value.op, value.value), value.value.ty) : null;
    case "binary": {
      const { op, left, right } = value;
      if (left.kind !== "const" || right.kind !== "const") return null;
      const order = comparison(op);
      if (order !== null) return typed(compare(types, order, left, right), types.bool);
      return typed(arithmetic(types, op, left, right), left.ty);
    }
    case "cast":
      return value.value.kind === "const" ? typed(cast(types, value.value, value.to), value.to) : null;
    case "use":
    case "aggregate":
    case "array":
    case "call":
    case "rt":
    case "await":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return null;
    default:
      return unreachable(value, "rvalue");
  }
}

function typed(value: MirConst | null, ty: TyId): Const | null {
  return value === null ? null : { kind: "const", value, ty };
}

function unary(types: TypeInterner, op: MirUnaryOp, { value, ty: id }: Const): MirConst | null {
  const ty = types.get(id);
  switch (op) {
    case "not":
      return value.kind === "bool" ? { kind: "bool", value: !value.value } : null;
    case "neg":
      if (value.kind === "float") return { kind: "float", value: -value.value };
      return value.kind === "int" && isInteger(ty) ? int(-value.value, ty) : null;
    case "bitNot":
      return value.kind === "int" && isInteger(ty) ? int(~value.value, ty) : null;
    default:
      return unreachable(op, "unary operator");
  }
}

function arithmetic(types: TypeInterner, op: MirBinaryOp, { value: a, ty: id }: Const, { value: b }: Const): MirConst | null {
  const ty = types.get(id);
  if (a.kind === "float" && b.kind === "float" && ty.kind === "float") {
    const result = floatArithmetic(op, toWidth(a.value, ty), toWidth(b.value, ty));
    return result === null ? null : { kind: "float", value: toWidth(result, ty) };
  }
  if (a.kind !== "int" || b.kind !== "int" || !isInteger(ty)) return null;
  const result = intArithmetic(op, a.value, b.value, ty);
  return result === null ? null : int(result, ty);
}

/**
 * On single-precision operands the double-precision result of these five operations,
 * rounded to single precision, is the correctly rounded single-precision result.
 */
function floatArithmetic(op: MirBinaryOp, a: number, b: number): number | null {
  switch (op) {
    case "add":
      return a + b;
    case "sub":
      return a - b;
    case "mul":
      return a * b;
    case "div":
      return a / b;
    case "rem":
      return a % b;
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
    case "eq":
    case "ne":
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return null;
    default:
      return unreachable(op, "binary operator");
  }
}

/** The result before it wraps. */
function intArithmetic(op: MirBinaryOp, a: bigint, b: bigint, ty: IntTy): bigint | null {
  switch (op) {
    case "add":
      return a + b;
    case "sub":
      return a - b;
    case "mul":
      return a * b;
    case "bitAnd":
      return a & b;
    case "bitOr":
      return a | b;
    case "bitXor":
      return a ^ b;
    case "shl": {
      const count = shiftCount(b, ty);
      return count === null ? null : a << count;
    }
    // Arithmetic on a signed type, logical on an unsigned one, whose values are not negative.
    case "shr": {
      const count = shiftCount(b, ty);
      return count === null ? null : a >> count;
    }
    // Logical on the bits of the operand.
    case "ushr": {
      const count = shiftCount(b, ty);
      return count === null ? null : (ty.kind === "int" ? BigInt.asUintN(ty.bits, a) : a) >> count;
    }
    case "div":
    case "rem":
    case "eq":
    case "ne":
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return null;
    default:
      return unreachable(op, "binary operator");
  }
}

/** The count modulo the width; null when that depends on the target. */
function shiftCount(count: bigint, ty: IntTy): bigint | null {
  if (ty.kind === "int") return BigInt.asUintN(64, count) % BigInt(ty.bits);
  return count >= 0n && count < 32n ? count : null;
}

/** The value wrapped to the type; null when the target decides what it wraps to. */
function int(value: bigint, ty: IntTy): MirConst | null {
  if (ty.kind === "usize") return value >= 0n && value < 1n << 32n ? { kind: "int", value } : null;
  return { kind: "int", value: ty.signed ? BigInt.asIntN(ty.bits, value) : BigInt.asUintN(ty.bits, value) };
}

function toWidth(value: number, { bits }: TyOf<"float">): number {
  return bits === 32 ? Math.fround(value) : value;
}

// Comparisons

type Comparison = Extract<MirBinaryOp, "eq" | "ne" | "lt" | "le" | "gt" | "ge">;

function comparison(op: MirBinaryOp): Comparison | null {
  switch (op) {
    case "eq":
    case "ne":
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return op;
    case "add":
    case "sub":
    case "mul":
    case "div":
    case "rem":
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
      return null;
    default:
      return unreachable(op, "binary operator");
  }
}

function compare(types: TypeInterner, op: Comparison, { value: a, ty: id }: Const, { value: b }: Const): MirConst | null {
  const ty = types.get(id);
  if (a.kind === "float" && b.kind === "float" && ty.kind === "float") return bool(holds(op, toWidth(a.value, ty), toWidth(b.value, ty)));
  if (a.kind === "int" && b.kind === "int") return bool(holds(op, a.value, b.value));
  if (a.kind === "bool" && b.kind === "bool") return bool(holds(op, Number(a.value), Number(b.value)));
  // Variants are numbered by declaration, which says nothing about an order of their values.
  if (a.kind === "enum" && b.kind === "enum" && (op === "eq" || op === "ne")) return bool(holds(op, a.variant, b.variant));
  return null;
}

function bool(value: boolean): MirConst {
  return { kind: "bool", value };
}

function holds<T extends number | bigint>(op: Comparison, a: T, b: T): boolean {
  switch (op) {
    case "eq":
      return a === b;
    case "ne":
      return a !== b;
    case "lt":
      return a < b;
    case "le":
      return a <= b;
    case "gt":
      return a > b;
    case "ge":
      return a >= b;
    default:
      return unreachable(op, "comparison");
  }
}

// Casts

/** A number has one representation as a double up to this magnitude. */
const EXACT = BigInt(Number.MAX_SAFE_INTEGER);

function cast(types: TypeInterner, { value, ty: from }: Const, to: TyId): MirConst | null {
  const target = types.get(to);
  const source = types.get(from);
  if (value.kind === "enum" && source.kind === "enum") {
    const literal = types.enumDef(source.def).variants[value.variant];
    if (!isInteger(target) || typeof literal !== "number" || !Number.isInteger(literal)) return null;
    const exact = BigInt(literal);
    const result = int(exact, target);
    return result?.kind === "int" && result.value === exact ? result : null;
  }
  if (value.kind === "int") {
    if (isInteger(target)) return int(value.value, target);
    if (target.kind !== "float") return null;
    // To single precision through a rounded double would round twice.
    const exact = value.value >= -EXACT && value.value <= EXACT;
    return exact || target.bits === 64 ? { kind: "float", value: toWidth(Number(value.value), target) } : null;
  }
  if (value.kind === "float" && source.kind === "float") {
    const number = toWidth(value.value, source);
    if (target.kind === "float") return { kind: "float", value: toWidth(number, target) };
    return isInteger(target) ? truncated(number, target) : null;
  }
  return null;
}

/** Toward zero, to the nearest value of the type when it is outside; not a number gives 0. */
function truncated(value: number, ty: IntTy): MirConst | null {
  if (Number.isNaN(value)) return { kind: "int", value: 0n };
  const bits = ty.kind === "usize" ? 64 : ty.bits;
  const signed = ty.kind === "int" && ty.signed;
  const max = (1n << BigInt(signed ? bits - 1 : bits)) - 1n;
  const min = signed ? -max - 1n : 0n;
  if (!Number.isFinite(value)) return int(value > 0 ? max : min, ty);
  const whole = BigInt(Math.trunc(value));
  return int(whole > max ? max : whole < min ? min : whole, ty);
}
