// Scalar arithmetic: the unary and binary operators and the numeric conversions.
//
// An integer of at most 32 bits is computed as a double, which holds every sum and
// difference of two of them exactly, and a product through Math.imul. An integer of 64
// bits is a bigint. Every result is reduced to its type at once.
//
// A `usize` has 32 bits, as on the guest and on the embedded targets. The width shows
// only where `usize` arithmetic wraps.

import { bug, unreachable } from "../support/assert.ts";
import type { IntBits, Ty } from "../types/ty.ts";
import { isInteger } from "../types/ty.ts";
import { expectBool, expectNumeric, type Value } from "./interp-value.ts";
import type { MirBinaryOp, MirUnaryOp } from "./nodes.ts";

/** The range of an integer type. */
export interface IntSpec {
  readonly bits: IntBits;
  readonly signed: boolean;
}

const USIZE: IntSpec = { bits: 32, signed: false };

/** The range of an integer type; undefined for any other type. */
export function intSpec(ty: Ty): IntSpec | undefined {
  return ty.kind === "usize" ? USIZE : ty.kind === "int" ? ty : undefined;
}

/** The value of an integer type that is congruent to an exact integer. A number must be an integer of magnitude at most 2^53. */
export function wrapInt(value: number | bigint, { bits, signed }: IntSpec): number | bigint {
  if (bits === 64) return signed ? BigInt.asIntN(64, BigInt(value)) : BigInt.asUintN(64, BigInt(value));
  if (typeof value === "bigint") return Number(signed ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value));
  if (bits === 32) return signed ? value | 0 : value >>> 0;
  const unused = 32 - bits;
  return signed ? (value << unused) >> unused : (value << unused) >>> unused;
}

/** The integer nearest to zero of a float, limited to the range of the type; NaN gives 0. */
export function saturateInt(value: number, spec: IntSpec): number | bigint {
  const { bits, signed } = spec;
  if (Number.isNaN(value)) return wrapInt(0, spec);
  const least = signed ? -(2 ** (bits - 1)) : 0;
  const beyond = 2 ** (signed ? bits - 1 : bits);
  if (value <= least) return wrapInt(BigInt(least), spec);
  if (value >= beyond) return wrapInt(BigInt(beyond) - 1n, spec);
  const whole = Math.trunc(value);
  return bits === 64 ? BigInt(whole) : whole + 0;
}

/** A float result in the precision of its type. */
export function roundFloat(value: number, ty: Ty): number {
  return ty.kind === "float" && ty.bits === 32 ? Math.fround(value) : value;
}

/** The conversion of `cast` between numeric types. */
export function convertNumber(value: number | bigint, from: Ty, to: Ty): number | bigint {
  const spec = intSpec(to);
  if (spec !== undefined) return from.kind === "float" ? saturateInt(Number(value), spec) : wrapInt(value, spec);
  if (to.kind !== "float") return bug(`there is no numeric conversion to a type of the kind "${to.kind}"`);
  if (to.bits === 32 && typeof value === "bigint") return singleFromBigInt(value);
  return roundFloat(Number(value), to);
}

/**
 * The `f32` nearest to an integer. Rounding to a double first would round twice, so the
 * bits below the highest 40 are folded into the lowest of them: the result has the same
 * nearest `f32`, and a double holds it exactly.
 */
function singleFromBigInt(value: bigint): number {
  const magnitude = value < 0n ? -value : value;
  const extra = BigInt(Math.max(0, magnitude.toString(2).length - 40));
  const top = magnitude >> extra;
  const sticky = top << extra === magnitude ? top : top | 1n;
  const rounded = Math.fround(Number(sticky) * 2 ** Number(extra));
  return value < 0n ? -rounded : rounded;
}

export function applyUnary(op: MirUnaryOp, value: Value, ty: Ty): Value {
  switch (op) {
    case "not":
      return !expectBool(value);
    case "neg": {
      const number = expectNumeric(value);
      return ty.kind === "float" ? -number : wrapInt(-number, specOf(ty, op));
    }
    case "bitNot":
      return wrapInt(~expectNumeric(value), specOf(ty, op));
    default:
      return unreachable(op, "unary operator");
  }
}

/** An operator on two numbers of the type `ty`, or a comparison of two bools. Enums compare by their literals, which the caller passes. */
export function applyBinary(op: MirBinaryOp, left: Value, right: Value, ty: Ty): Value {
  switch (op) {
    case "eq":
      return left === right;
    case "ne":
      return left !== right;
    case "lt":
      return left < right;
    case "le":
      return left <= right;
    case "gt":
      return left > right;
    case "ge":
      return left >= right;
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
    case "ushr": {
      const a = expectNumeric(left);
      const b = expectNumeric(right);
      if (!isInteger(ty)) return roundFloat(floatOp(op, Number(a), Number(b)), ty);
      const spec = specOf(ty, op);
      return typeof a === "bigint" || typeof b === "bigint" ? wrapInt(wideOp(op, BigInt(a), BigInt(b)), spec) : wrapInt(narrowOp(op, a, b, spec), spec);
    }
    default:
      return unreachable(op, "binary operator");
  }
}

type Arithmetic = Exclude<MirBinaryOp, "eq" | "ne" | "lt" | "le" | "gt" | "ge">;

/** The double of the exact result for `f32` operands rounds once more to the `f32` nearest to it: a double has more than twice the precision. */
function floatOp(op: Arithmetic, a: number, b: number): number {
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
      return bug(`"${op}" of two floats`);
    default:
      return unreachable(op, "float operator");
  }
}

function narrowOp(op: Arithmetic, a: number, b: number, { bits, signed }: IntSpec): number {
  // The count is taken modulo the width, also when it is negative.
  const count = b & (bits - 1);
  switch (op) {
    case "add":
      return a + b;
    case "sub":
      return a - b;
    case "mul":
      return Math.imul(a, b);
    case "bitAnd":
      return a & b;
    case "bitOr":
      return a | b;
    case "bitXor":
      return a ^ b;
    case "shl":
      return a << count;
    case "shr":
      return signed ? a >> count : a >>> count;
    case "ushr":
      return bitPattern(a, bits) >>> count;
    case "div":
    case "rem":
      return bug(`"${op}" of two integers`);
    default:
      return unreachable(op, "integer operator");
  }
}

/** The bits of an integer as an unsigned number. */
function bitPattern(value: number, bits: IntBits): number {
  return bits >= 32 ? value >>> 0 : value & (2 ** bits - 1);
}

function wideOp(op: Arithmetic, a: bigint, b: bigint): bigint {
  const count = b & 63n;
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
    case "shl":
      return a << count;
    // An unsigned value is not negative, so the shift fills with zeros.
    case "shr":
      return a >> count;
    case "ushr":
      return BigInt.asUintN(64, a) >> count;
    case "div":
    case "rem":
      return bug(`"${op}" of two integers`);
    default:
      return unreachable(op, "integer operator");
  }
}

function specOf(ty: Ty, op: string): IntSpec {
  return intSpec(ty) ?? bug(`"${op}" of a value of the kind "${ty.kind}"`);
}
