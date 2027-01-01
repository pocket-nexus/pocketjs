/**
 * Narrowings of values: the same value in a type with fewer values.
 *
 * With the proof "flow" the checker has shown that the value is in the smaller type. With
 * "assert" the author says so, and another value is the trap `assert-variant`. A narrowing
 * that selects a part of the storage is a place and is in `place.ts`.
 */

import type { HirNarrowKind } from "../hir/nodes.ts";
import { findNarrowing } from "../hir/verify-coerce.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { MirConst, Operand, TrapReason } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { literalsOf, mapElements, mapLiteral, placeOfValue } from "./coerce-parts.ts";
import { convert } from "./coerce-convert.ts";
import type { FnCx } from "./context.ts";
import { ifPresent } from "./place-option.ts";
import { variantNames, variantOfMember } from "./place.ts";
import { target } from "./binding.ts";

/** The value in the smaller type `to`. */
export function narrowValue(cx: FnCx, how: HirNarrowKind, value: Operand, to: TyId, proof: "flow" | "assert"): Operand {
  const { f } = cx;
  const { types } = cx.shared;
  const outside: Exclude<TrapReason, "throw"> = proof === "flow" ? "unreachable" : "assert-variant";
  switch (how) {
    case "some": {
      const from = placeOfValue(cx, value);
      if (proof === "assert") ifPresent(cx, target(from), null, () => f.trap("assert-present"));
      return op.read(f.project(from, proj.some));
    }
    case "variant": {
      const from = placeOfValue(cx, value);
      const name = variantOfMember(cx, from.ty, to);
      if (proof === "assert") f.match(from, [{ pattern: { kind: "variant", name }, body: () => {} }, { pattern: { kind: "default" }, body: () => f.trap(outside) }], { exhaustive: true });
      return op.read(f.project(from, proj.variant(name)));
    }
    case "subunion": {
      const from = placeOfValue(cx, value);
      const result = cx.slot(to);
      const { variants } = types.unionDef(expectKind(types.get(from.ty), "union").def);
      const kept = types.unionDef(expectKind(types.get(to), "union").def).variants.map(({ shape }) => shape);
      const names = variantNames(cx.shared, from.ty);
      const arms = variants.flatMap(({ shape }, i) => {
        const name = names[i] ?? bug("a member of a union without a name");
        if (!kept.includes(shape)) return [];
        return [{ pattern: { kind: "variant" as const, name }, body: () => f.assign(result, rv.use(convert(cx, op.read(f.project(from, proj.variant(name))), to))) }];
      });
      f.match(from, arms.length === variants.length ? arms : [...arms, { pattern: { kind: "default" as const }, body: () => f.trap(outside) }], { exhaustive: true });
      return op.read(result);
    }
    case "subenum":
      return mapLiteral(cx, value, to, () => f.trap(outside));
    case "never":
      f.trap(outside === "assert-variant" ? outside : "unreachable");
      return op.read(cx.slot(to));
    case "int-to-enum":
      return fromConstants(cx, value, to, (literal) => (typeof literal === "number" ? { kind: "int", value: BigInt(literal) } : bug("a numeric enum has a text")), outside);
    case "str-to-enum":
      return fromConstants(cx, value, to, (literal) => ({ kind: "str", value: String(literal) }), outside);
    case "map-array":
      return mapElements(cx, placeOfValue(cx, value), to, (item, elem) => {
        const from = item.kind === "const" ? item.ty : item.place.ty;
        return narrowValue(cx, findNarrowing(types, from, elem) ?? bug("the elements of an array have no narrowing"), item, elem, proof);
      });
    default:
      return unreachable(how, "narrowing");
  }
}

/** The variant whose value an integer or a string is. */
function fromConstants(cx: FnCx, value: Operand, to: TyId, constant: (literal: string | number | boolean) => MirConst, outside: Exclude<TrapReason, "throw">): Operand {
  const { f } = cx;
  const result = cx.slot(to);
  const arms = literalsOf(cx, to).map((literal, variant) => ({
    pattern: { kind: "const" as const, values: [constant(literal)] },
    body: () => f.assign(result, rv.use(op.enumVariant(variant, to))),
  }));
  f.match(placeOfValue(cx, value), [...arms, { pattern: { kind: "default" as const }, body: () => f.trap(outside) }], { exhaustive: true });
  return op.read(result);
}
