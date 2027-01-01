// Assignments and the places they write.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirAssignExpr, HirExpr } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";
import { binaryDomain } from "./verify-operators.ts";
import { placeRoot } from "./visit.ts";

export function verifyAssign(cx: VerifyContext, expr: HirAssignExpr): void {
  const { place, op, value, ty } = expr;
  if (!verifyTarget(cx, expr, place)) return;
  const takes = (ok: boolean, law: string, found: TyId): void => cx.expr(expr, "assign-value", ok, `"${op}" ${law}`, found);
  const yields = (expected: TyId): void => cx.expr(expr, "assign-type", ty === expected, `the type is that of the place after the assignment, ${cx.tyText(expected)}`, ty);
  const { bool } = cx.types;
  switch (op) {
    case "set":
      takes(value.ty === place.ty, `stores a value of the type ${cx.tyText(place.ty)} of the place`, value.ty);
      return yields(place.ty);
    case "and":
    case "or":
      takes(place.ty === bool, "writes a bool", place.ty);
      takes(value.ty === bool, "takes a bool", value.ty);
      return yields(place.ty);
    case "coalesce": {
      const inner = cx.q.optionInner(place.ty);
      if (inner === null) return takes(false, "writes an option", place.ty);
      const fits = value.ty === inner || value.ty === place.ty;
      takes(fits, `takes ${cx.tyText(inner)} or an option of it`, value.ty);
      return yields(fits ? value.ty : inner);
    }
    case "concat":
      takes(place.ty === cx.types.str, "writes a string", place.ty);
      takes(cx.q.isDisplayable(value.ty), "takes a value with a text form", value.ty);
      return yields(place.ty);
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
      const domain = binaryDomain(cx, op);
      takes(domain.takes(place.ty), `takes ${domain.law}`, place.ty);
      takes(value.ty === place.ty, `takes two operands of one type, the place is ${cx.tyText(place.ty)}`, value.ty);
      return yields(place.ty);
    }
    default:
      return unreachable(op, "assignment operator");
  }
}

/**
 * Checks that `place` can be written and returns whether it is a place at all. A path
 * below a `const` binding is writable: `mutable` is about the binding.
 */
function verifyTarget(cx: VerifyContext, expr: HirAssignExpr, place: HirExpr): boolean {
  const root = placeRoot(place);
  cx.expr(expr, "assign-place", root !== null, `the target is a place, not a "${place.kind}"`);
  if (root === null) return false;
  switch (root.kind) {
    case "local": {
      const local = cx.localAt(root.local);
      if (local !== null && isBare(place)) cx.expr(expr, "assign-mutable", local.mutable, `the local ${local.name} is mutable`);
      return true;
    }
    case "global": {
      const def = cx.defAt(root.def);
      if (isBare(place) && (def?.kind === "global" || def?.kind === "externGlobal")) cx.expr(expr, "assign-mutable", def.mutable, `the binding ${def.name} is mutable`);
      return true;
    }
    case "vue.refValue": {
      const cell = cx.q.as(root.ref.ty, "cell");
      if (cell !== null) cx.expr(expr, "assign-mutable", cell.access !== "read", "the ref can be written", root.ref.ty);
      return true;
    }
    case "vue.reactiveValue":
      // `vue.reactiveValue` admits cells that can be written and no others.
      return true;
    default:
      return unreachable(root, "place root");
  }
}

/** The place is the binding itself, seen at its declared or at a narrowed type. */
function isBare(place: HirExpr): boolean {
  return place.kind === "narrow" ? isBare(place.value) : place.kind === "local" || place.kind === "global";
}
