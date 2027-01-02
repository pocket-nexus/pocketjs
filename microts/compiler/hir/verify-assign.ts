// Assignments and the places they write.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirAssignExpr, HirExpr } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";
import { binaryDomain } from "./verify-operators.ts";
import { isPlaceExpr, placeRoot } from "./visit.ts";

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
      if (!cx.q.is(place.ty, "option")) return takes(false, "writes an option", place.ty);
      const present = cx.q.presentPart(place.ty);
      const fits = value.ty === present || value.ty === place.ty;
      takes(fits, `takes ${cx.tyText(present)} or the type of the place`, value.ty);
      return yields(fits ? value.ty : present);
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

/** Checks that `place` can be written and returns whether it is a place at all. */
function verifyTarget(cx: VerifyContext, expr: HirAssignExpr, place: HirExpr): boolean {
  const isPlace = isPlaceExpr(place) && !isBase(place);
  cx.expr(expr, "assign-place", isPlace, `the target is a place, not a "${place.kind}"`);
  const law = isPlace ? readOnly(cx, place, "value") : null;
  if (law !== null) cx.expr(expr, "assign-mutable", false, law);
  return isPlace;
}

/**
 * What must hold for a write to a place and does not, or null. A write of the "value"
 * replaces what the place holds, and one of its "content" changes the object it holds. A
 * path below a `const` binding, and the object the binding holds, can be written:
 * `mutable` is about the binding.
 */
export function readOnly(cx: VerifyContext, place: HirExpr, write: "value" | "content"): string | null {
  const root = placeRoot(place);
  if (root === null) return null;
  const rebinds = write === "value" && isBare(place);
  switch (root.kind) {
    case "local": {
      const local = cx.localAt(root.local);
      return rebinds && local?.mutable === false ? `the local ${local.name} is mutable` : null;
    }
    case "global": {
      const def = cx.defAt(root.def);
      const binding = def?.kind === "global" || def?.kind === "externGlobal" ? def : null;
      return rebinds && binding?.mutable === false ? `the binding ${binding.name} is mutable` : null;
    }
    case "vue.refValue":
      // The ref is below the place, so the place may be sound and the type of the ref not.
      return cx.isSound(root.ref.ty) && cx.q.as(root.ref.ty, "cell")?.access === "read" ? "the ref can be written" : null;
    case "vue.reactiveValue":
      // `vue.reactiveValue` admits cells that can be written and no others.
      return null;
    default:
      return unreachable(root, "place root");
  }
}

/** The place holds a value of a newtype and is seen at the type of its base, which a new value does not have. */
function isBase(place: HirExpr): boolean {
  return place.kind === "narrow" ? isBase(place.value) : place.kind === "coerce";
}

/** The place is the binding itself, seen at its declared or at a narrowed type. */
function isBare(place: HirExpr): boolean {
  return place.kind === "narrow" ? isBare(place.value) : place.kind === "local" || place.kind === "global";
}
