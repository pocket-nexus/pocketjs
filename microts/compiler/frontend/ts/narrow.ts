// Flow narrowing.
//
// What is left of a type is found from the type of the value and not from that of the
// checker, which does not know the kinds of numbers: the checker says which absent values are
// left, and which members of a union it can be. An enum keeps its type, and a position
// that asks for fewer variants narrows it.
import ts from "typescript";
import type { HirExpr } from "../../hir/nodes.ts";
import { unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { UnionVariant } from "../../types/defs.ts";
import { ABSENCES } from "../../types/absence.ts";
import type { LiteralValue } from "../../types/keys.ts";
import type { Absence } from "../../types/ty.ts";
import { withoutAbsences } from "./absence.ts";
import { converts } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { literalValueOf } from "./types-literal.ts";

/**
 * A reference to a variable or a property path with the type the checker gives it at this
 * position: a `narrow` by control flow around `expr` when that is smaller than the declared type.
 * Called for every read of a variable and of a member, not for the target of an assignment.
 * A position whose type takes the declared type gets the value as it is stored.
 */
export function narrowReference(cx: FnContext, node: ts.Expression, expr: HirExpr, expected: TyId | null = null): HirExpr {
  if (expected !== null && (expected === cx.types.unit || converts(cx, expr.ty, expected))) return expr;
  return narrowTo(cx, expr, cx.tsType(node), node);
}

/** `expr` with the type that is left when the checker's type of it is `flow`. */
export function narrowTo(cx: FnContext, expr: HirExpr, flow: ts.Type, at: ts.Node): HirExpr {
  const { types, hir } = cx;
  // The checker gives `never` to code it takes for unreachable; the value keeps its type there.
  if ((flow.flags & (ts.TypeFlags.Never | ts.TypeFlags.Any)) !== 0) return expr;
  const ty = types.get(expr.ty);
  switch (ty.kind) {
    case "option": {
      const left = withoutAbsences(cx, expr, ABSENCES.filter((absent) => !canBeAbsent(flow, absent, cx.checker)), cx.claims.proofAt(at));
      const { kind } = types.get(left.ty);
      // `T | undefined` without `undefined` is `T`, whatever the checker writes for it.
      return kind === "option" || kind === "param" ? left : narrowTo(cx, left, flow, at);
    }
    case "union": {
      const { discriminant, variants } = types.unionDef(ty.def);
      const left = membersOf(cx, variants, discriminant, flow, at);
      const [only] = left;
      if (only === undefined || left.length === variants.length) return expr;
      if (left.length === 1) return hir.narrow("variant", cx.claims.proofAt(at), expr, types.object(only.shape));
      return hir.narrow("subunion", cx.claims.proofAt(at), expr, types.unionOf(types.internUnion(discriminant, left)));
    }
    case "param": {
      // `T & {}`: whether an instance of the parameter can be absent is the question of the type lowering.
      if (!flow.isIntersection()) return expr;
      return cx.lowerType(flow, at) === types.error ? cx.poisoned(at) : expr;
    }
    case "never":
    case "unit":
    case "null":
    case "bool":
    case "int":
    case "usize":
    case "float":
    case "str":
    case "enum":
    case "newtype":
    case "array":
    case "fixed":
    case "tuple":
    case "object":
    case "cap":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "sum":
    case "unitref":
    case "instance":
    case "unitdata":
    case "error":
      return expr;
    default:
      return unreachable(ty, "type");
  }
}

/** The type a value of type `ty` has when the checker's type of it is `flow`. */
export function narrowedType(cx: FnContext, ty: TyId, flow: ts.Type, at: ts.Node): TyId {
  const sample = cx.hir.expr("seq", { stmts: [], value: cx.hir.error(cx.span(at)) }, ty, cx.span(at));
  return narrowTo(cx, sample, flow, at).ty;
}

/** Whether the absent value is one of the type. An instance of a type parameter can be absent where its constraint can. */
function canBeAbsent(type: ts.Type, absent: Absence, checker: ts.TypeChecker): boolean {
  const members = type.isUnion() ? type.types : [type];
  const flags = (absent === "null" ? ts.TypeFlags.Null : ts.TypeFlags.Undefined | ts.TypeFlags.Void) | ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  return members.some((member) => {
    if ((member.flags & ts.TypeFlags.TypeParameter) === 0) return (member.flags & flags) !== 0;
    const constraint = checker.getBaseConstraintOfType(member);
    return constraint === undefined || canBeAbsent(constraint, absent, checker);
  });
}

/** The members the value can be, by the values the discriminant has in the members of the checker's type. */
function membersOf(cx: FnContext, variants: readonly UnionVariant[], discriminant: string, flow: ts.Type, at: ts.Node): readonly UnionVariant[] {
  const values = new Set<LiteralValue>();
  for (const member of flow.isUnion() ? flow.types : [flow]) {
    const property = cx.checker.getPropertyOfType(member, discriminant);
    // `undefined` beside the members of an option.
    if (property === undefined) continue;
    const type = cx.checker.getTypeOfSymbolAtLocation(property, at);
    for (const part of type.isUnion() ? type.types : [type]) {
      const value = literalValueOf(part, cx.checker);
      if (value === undefined) return variants;
      values.add(value);
    }
  }
  return variants.filter(({ tag }) => values.has(tag));
}
