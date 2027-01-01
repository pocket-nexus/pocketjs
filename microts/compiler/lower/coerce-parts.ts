// The parts of values that conversions and narrowings take apart and put together.

import { op, proj, rv } from "../mir/construct.ts";
import type { MirConst, Operand, Place } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { LiteralValue } from "../types/keys.ts";
import { expectKind } from "../types/ty.ts";
import type { FnCx } from "./context.ts";

/** The place an operand reads. A constant gets a local. */
export function placeOfValue(cx: FnCx, value: Operand): Place {
  return value.kind === "const" ? cx.f.local(cx.f.let(value.ty, rv.use(value))) : value.place;
}

/** An element of a tuple or a fixed array at a constant position. */
export function elementAt(cx: FnCx, of: Place, index: number): Place {
  return cx.f.project(of, cx.shared.types.get(of.ty).kind === "tuple" ? proj.tupleField(index) : proj.index(cx.f.i32(index)));
}

// ------------------------------------------------------------------------------------
// Sets of literals: enums and bool
// ------------------------------------------------------------------------------------

const BOOLEANS: readonly LiteralValue[] = [false, true];

/** The values of an enum in the order of its variants. `bool` is the set of both booleans. */
export function literalsOf(cx: FnCx, id: TyId): readonly LiteralValue[] {
  const { types } = cx.shared;
  const ty = types.get(id);
  return ty.kind === "bool" ? BOOLEANS : types.enumDef(expectKind(ty, "enum").def).variants;
}

/** The constant a literal is in an enum or `bool`; null when the type does not have it. */
export function literalIn(cx: FnCx, literal: LiteralValue, ty: TyId): Operand | null {
  const variant = literalsOf(cx, ty).indexOf(literal);
  if (variant < 0) return null;
  return cx.shared.types.get(ty).kind === "bool" ? cx.f.bool(literal === true) : op.enumVariant(variant, ty);
}

/**
 * A value of one set of literals in another. `outside` runs where the target does not have
 * the value and does not continue.
 */
export function mapLiteral(cx: FnCx, value: Operand, to: TyId, outside: () => void): Operand {
  const { f } = cx;
  const from = operandType(value);
  const literals = literalsOf(cx, from);
  const constant = (index: number): MirConst => (cx.shared.types.get(from).kind === "bool" ? { kind: "bool", value: index === 1 } : { kind: "enum", variant: index });
  if (value.kind === "const") {
    const known = value.value.kind === "enum" ? literals[value.value.variant] : value.value.kind === "bool" ? value.value.value : undefined;
    const converted = known === undefined ? null : literalIn(cx, known, to);
    if (converted !== null) return converted;
  }
  const inside = literals.flatMap((literal, i) => {
    const converted = literalIn(cx, literal, to);
    return converted === null ? [] : [{ value: constant(i), converted }];
  });
  const coversAll = inside.length === literals.length;
  const [only] = inside;
  if (coversAll && inside.length === 1 && only !== undefined) return only.converted;
  const result = cx.slot(to);
  const arms = inside.map(({ value: pattern, converted }) => ({ pattern: { kind: "const" as const, values: [pattern] }, body: () => f.assign(result, rv.use(converted)) }));
  f.match(placeOfValue(cx, value), coversAll ? arms : [...arms, { pattern: { kind: "default" as const }, body: outside }], { exhaustive: true });
  return op.read(result);
}

// ------------------------------------------------------------------------------------
// Arrays
// ------------------------------------------------------------------------------------

/** A new array with the results of `each` for the elements of the array at `from`. */
export function mapElements(cx: FnCx, from: Place, to: TyId, each: (item: Operand, elem: TyId) => Operand): Operand {
  const { f } = cx;
  const { types, tys } = cx.shared;
  const { elem } = expectKind(types.get(to), "array");
  const given = types.elementType(from.ty) ?? bug("a conversion of the elements of a value that is no array");
  const count = cx.temp(types.i32, rv.rt("seq.length", [op.read(from)], types.i32), "length");
  const result = cx.slot(to);
  f.assign(result, rv.rt("seq.withCapacity", [count], to));
  f.forEach({ item: "item", binding: tys.facts.copy(given) ? "value" : "ref", source: op.read(from) }, (item) => {
    f.eval(rv.rt("seq.push", [op.read(result), each(f.read(item), elem)], types.unit));
  });
  return op.read(result);
}
