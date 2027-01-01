// `Math.floor`, `ceil`, `round` and `trunc` where an integer is wanted.
//
// Each gives a whole number, so like a number literal it has no type a position could
// disagree with: in a position of an integer type, and beside an operand of one, it is the
// conversion to that type, which saturates and gives 0 for NaN. The same holds for a sum, a
// difference, a product, a negation or a choice of such numbers and literals.
import type { IntrinsicId } from "../../hir/intrinsics.ts";
import type { HirExpr } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { isInteger } from "../../types/ty.ts";
import type { FnContext } from "./context.ts";
import { intrinsic, presentType } from "./exprs-kit.ts";
import { constantAs, constantOfLiteral } from "./numeric.ts";

/** The functions of `Math` that give a whole number, and each as an `i32`. */
const ROUNDINGS: ReadonlyMap<IntrinsicId, IntrinsicId> = new Map<IntrinsicId, IntrinsicId>([
  ["math.floor", "num.floorToInt"],
  ["math.ceil", "num.ceilToInt"],
  ["math.round", "num.roundToInt"],
  ["math.trunc", "num.truncToInt"],
]);

/**
 * The value as an integer of the type `expected`, or of the one a newtype measures in. Null
 * when a part of the value is neither rounded nor a whole literal, when it has no rounded
 * part, and for any other type.
 */
export function roundedTo(cx: FnContext, value: HirExpr, expected: TyId): HirExpr | null {
  const { types } = cx;
  const to = types.get(expected);
  const base = to.kind === "newtype" ? types.newtype(to.def).base : expected;
  if (!isInteger(types.get(base)) || types.get(value.ty).kind !== "float" || !isRounded(value)) return null;
  return wholeAs(cx, value, base);
}

/** The values, where one is an integer, with the rounded ones at its type. */
export function besideIntegers(cx: FnContext, values: readonly HirExpr[]): readonly HirExpr[] {
  const ty = values.map((value) => presentType(cx, value.ty)).find((ty) => isInteger(cx.types.get(ty)));
  return ty === undefined ? values : values.map((value) => roundedTo(cx, value, ty) ?? value);
}

/** Whether a part of the value is a call of one of the functions. */
function isRounded(value: HirExpr): boolean {
  switch (value.kind) {
    case "intrinsic":
      return ROUNDINGS.has(value.op) || (isChoice(value.op) && value.args.some(isRounded));
    case "unary":
      return value.op === "neg" && isRounded(value.operand);
    case "binary":
      return isClosed(value.op) && (isRounded(value.left) || isRounded(value.right));
    case "cond":
      return isRounded(value.then) || isRounded(value.else);
    default:
      // Any other expression has a type of its own.
      return false;
  }
}

/** Rebuilds the value at an integer type. Null where a part cannot have it. */
function wholeAs(cx: FnContext, value: HirExpr, ty: TyId): HirExpr | null {
  const { types, hir } = cx;
  const { span } = value;
  const both = (a: HirExpr, b: HirExpr, build: (a: HirExpr, b: HirExpr) => HirExpr): HirExpr | null => {
    const [left, right] = [wholeAs(cx, a, ty), wholeAs(cx, b, ty)];
    return left === null || right === null ? null : build(left, right);
  };
  switch (value.kind) {
    case "literal": {
      const constant = constantOfLiteral(cx, value);
      return constant === null ? null : constantAs(cx, constant, ty, span);
    }
    case "intrinsic": {
      const op = ROUNDINGS.get(value.op);
      if (op !== undefined) return ty === types.i32 ? intrinsic(cx, op, value.args, ty, span) : intrinsic(cx, "num.cast", [value], ty, span);
      const [a, b] = value.args;
      return isChoice(value.op) && a !== undefined && b !== undefined ? both(a, b, (left, right) => intrinsic(cx, value.op, [left, right], ty, span)) : null;
    }
    case "unary": {
      const operand = value.op === "neg" ? wholeAs(cx, value.operand, ty) : null;
      return operand === null ? null : hir.unary("neg", operand, span);
    }
    case "binary": {
      const { op } = value;
      return isClosed(op) ? both(value.left, value.right, (left, right) => hir.binary(op, left, right, span)) : null;
    }
    case "cond":
      return both(value.then, value.else, (then, otherwise) => hir.expr("cond", { cond: value.cond, then, else: otherwise }, ty, span));
    default:
      // Any other expression has a type of its own.
      return null;
  }
}

/** The result is one of the two operands. */
function isChoice(op: IntrinsicId): boolean {
  return op === "num.min" || op === "num.max";
}

/** The operators under which whole numbers stay whole. */
function isClosed(op: string): op is "add" | "sub" | "mul" {
  return op === "add" || op === "sub" || op === "mul";
}
