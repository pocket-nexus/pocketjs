// The typing rules of unary, binary and short-circuit operators.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirBinaryExpr, HirBinaryOp, HirLogicalExpr, HirUnaryExpr } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";

export function verifyUnary(cx: VerifyContext, expr: HirUnaryExpr): void {
  const { q } = cx;
  const { bool } = cx.types;
  const { op, operand, ty } = expr;
  const requires = (ok: boolean, law: string, found: TyId): void => cx.expr(expr, "unary", ok, `"${op}" ${law}`, found);
  switch (op) {
    case "not":
      requires(operand.ty === bool, "takes a bool", operand.ty);
      return requires(ty === bool, "yields a bool", ty);
    case "isSome":
    case "isNull":
    case "isUndefined":
      return requires(ty === bool, "yields a bool", ty);
    case "neg":
      requires(q.isNumeric(operand.ty), "takes a number", operand.ty);
      return requires(ty === operand.ty, "yields the type of its operand", ty);
    case "bitNot":
      requires(q.isInteger(operand.ty), "takes an integer", operand.ty);
      return requires(ty === operand.ty, "yields the type of its operand", ty);
    default:
      return unreachable(op, "unary operator");
  }
}

export function verifyBinary(cx: VerifyContext, expr: HirBinaryExpr): void {
  const { op, left, right, ty } = expr;
  const { takes, law, compares } = binaryDomain(cx, op);
  cx.expr(expr, "binary-operands", left.ty === right.ty, `"${op}" takes two operands of one type, the left is ${cx.tyText(left.ty)}`, right.ty);
  cx.expr(expr, "binary-operands", takes(left.ty), `"${op}" takes ${law}`, left.ty);
  if (compares) cx.expr(expr, "binary-type", ty === cx.types.bool, `"${op}" yields a bool`, ty);
  else cx.expr(expr, "binary-type", ty === left.ty, `"${op}" yields the type of its operands`, ty);
}

/** The operand types of an operator; also used for compound assignment. */
export function binaryDomain(cx: VerifyContext, op: HirBinaryOp): { readonly takes: (ty: TyId) => boolean; readonly law: string; readonly compares: boolean } {
  const { q } = cx;
  switch (op) {
    case "add":
    case "sub":
    case "mul":
      return { takes: (ty) => q.isNumeric(ty), law: "numbers", compares: false };
    case "div":
    case "rem":
      return { takes: (ty) => q.is(ty, "float"), law: "floats", compares: false };
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
      return { takes: (ty) => q.isInteger(ty), law: "integers", compares: false };
    case "eq":
    case "ne":
      return { takes: (ty) => q.isComparable(ty), law: "scalars, strings, enums and options of those", compares: true };
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return { takes: (ty) => q.isOrdered(ty), law: "numbers and strings", compares: true };
    default:
      return unreachable(op, "binary operator");
  }
}

export function verifyLogical(cx: VerifyContext, expr: HirLogicalExpr): void {
  const { op, left, right, ty } = expr;
  const { bool } = cx.types;
  switch (op) {
    case "and":
    case "or":
      cx.expr(expr, "logical", left.ty === bool, `"${op}" takes a bool on the left`, left.ty);
      cx.expr(expr, "logical", right.ty === bool, `"${op}" takes a bool on the right`, right.ty);
      return cx.expr(expr, "logical", ty === bool, `"${op}" yields a bool`, ty);
    case "coalesce": {
      if (!cx.q.is(left.ty, "option")) return cx.expr(expr, "logical", false, '"coalesce" takes an option on the left', left.ty);
      const present = cx.q.presentPart(left.ty);
      cx.expr(expr, "logical", right.ty === present || cx.q.presentPart(right.ty) === present, `the right operand is ${cx.tyText(present)} or an option of it`, right.ty);
      return cx.expr(expr, "logical", ty === right.ty, "the result has the type of the right operand", ty);
    }
    default:
      return unreachable(op, "logical operator");
  }
}
