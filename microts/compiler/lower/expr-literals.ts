// Constants, and the literals of objects, arrays and tuples.

import type { HirArrayExpr, HirArrayPart, HirExpr, HirLiteralExpr, HirObjectExpr, HirTupleExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { MirConst, Operand, Place } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import { target } from "./binding.ts";
import { convert } from "./coerce-convert.ts";
import { placeOfValue } from "./coerce-parts.ts";
import type { FnCx } from "./context.ts";
import { keepAcross, lowerExpr, lowerOperands } from "./expr.ts";
import { making } from "./notes.ts";
import { ifPresent } from "./place-option.ts";
import { readTarget } from "./targets.ts";

export function lowerLiteral(cx: FnCx, expr: HirLiteralExpr): Operand {
  const ty = cx.ty(expr);
  return expr.value.kind === "null" ? nullAt(cx, ty) : constant(cx, expr.value, ty);
}

/** The one value of the type `null`, or the absent value of an option that has `null` for it. */
export function nullAt(cx: FnCx, ty: TyId): Operand {
  return ty === cx.shared.types.null ? op.constant({ kind: "unit" }, ty) : op.none(ty);
}

/** A constant of a type that can wrap the type of the literal. */
function constant(cx: FnCx, value: MirConst, id: TyId): Operand {
  const { types } = cx.shared;
  const ty = types.get(id);
  if (ty.kind === "newtype") return cx.temp(id, rv.newtype(id, constant(cx, value, types.newtype(ty.def).base)));
  return ty.kind === "cap" ? convert(cx, op.constant(value, ty.inner), id) : op.constant(value, id);
}

// ------------------------------------------------------------------------------------
// Objects
// ------------------------------------------------------------------------------------

/** What a part of an object literal says about one property. */
interface Given {
  readonly value: Operand;
  /** The property can be absent in a spread object, which leaves the earlier value. */
  readonly optional: boolean;
}

/**
 * The parts are evaluated in order. The object is built after the last one: for each
 * property, the last part that gives it decides.
 */
export function lowerObjectLiteral(cx: FnCx, expr: HirObjectExpr): Operand {
  const ty = cx.ty(expr);
  const given = new Map<string, Given[]>();
  const add = (name: string, value: Given): void => {
    const known = given.get(name);
    if (known === undefined || !value.optional) given.set(name, [value]);
    else known.push(value);
  };
  for (const [i, part] of expr.parts.entries()) {
    const later = expr.parts.slice(i + 1).map((next) => next.value);
    const value = lowerExpr(cx, part.value);
    if (part.kind === "field") add(part.name, { value: keepAcross(cx, value, later), optional: false });
    else for (const [name, field] of spreadFields(cx, value)) add(name, { ...field, value: keepAcross(cx, field.value, later) });
  }
  const { fields } = cx.shared.b.types.structs.get(expectKind(cx.shared.types.get(ty), "object").shape);
  // A property the literal leaves out is optional.
  return cx.temp(ty, rv.struct(ty, fields.map(({ name, ty: fieldTy }) => [name, propertyValue(cx, given.get(name) ?? [], fieldTy)])));
}

function spreadFields(cx: FnCx, value: Operand): readonly (readonly [string, Given])[] {
  const { types } = cx.shared;
  const from = placeOfValue(cx, value);
  const { declOrder, id } = types.shape(expectKind(types.get(from.ty), "object").shape);
  return declOrder.map((name) => {
    const field = types.fieldOf(id, name) ?? bug("a property without a definition");
    return [name, { value: op.read(cx.f.project(from, proj.field(name))), optional: field.optional }];
  });
}

/** The value of a property: that of the last part which has it. All but the first of `given` can be absent. */
function propertyValue(cx: FnCx, given: readonly Given[], ty: TyId): Operand {
  const last = given.at(-1);
  if (last === undefined) return op.none(ty);
  if (given.length === 1) return convert(cx, last.value, ty);
  const { f } = cx;
  const result = cx.slot(ty);
  const choose = (from: number): void => {
    const { value } = given[from] ?? bug("a property without a value");
    if (from === 0) return f.assign(result, rv.use(convert(cx, value, ty)));
    ifPresent(cx, target(placeOfValue(cx, value)), (payload) => f.assign(result, rv.use(convert(cx, readTarget(cx, payload), ty))), () => choose(from - 1));
  };
  choose(given.length - 1);
  return op.read(result);
}

// ------------------------------------------------------------------------------------
// Arrays and tuples
// ------------------------------------------------------------------------------------

export function lowerArray(cx: FnCx, expr: HirArrayExpr): Operand {
  const ty = cx.ty(expr);
  const array = cx.shared.types.get(ty);
  const firstSpread = expr.parts.findIndex(({ kind }) => kind === "spread");
  const isList = firstSpread < 0;
  const leading = isList ? expr.parts : expr.parts.slice(0, firstSpread);
  if (array.kind === "fixed") return isList ? cx.temp(ty, rv.fixed(ty, lowerOperands(cx, leading.map(valueOfPart)))) : bug("a fixed array with a spread");
  // `[]` has the type of the empty tuple where no element type is known.
  if (array.kind === "tuple") return lowerTupleOf(cx, ty, expr.parts.map(valueOfPart));
  const { elem } = expectKind(array, "array");
  if (isList) return cx.temp(ty, rv.array(elem, lowerOperands(cx, leading.map(valueOfPart))));
  return spreadArray(cx, ty, elem, leading, expr.parts.slice(firstSpread));
}

/** The array grows part by part, so a spread sees the source array as it is at that moment. */
function spreadArray(cx: FnCx, ty: TyId, elem: TyId, leading: readonly HirArrayPart[], rest: readonly HirArrayPart[]): Operand {
  const { f } = cx;
  const { unit } = cx.shared.types;
  const result = cx.slot(ty);
  const [first, ...others] = rest;
  const startsWithCopy = leading.length === 0 && first !== undefined && cx.ty(first.value) === ty;
  if (startsWithCopy) f.assign(result, making(cx, rv.use(lowerExpr(cx, first.value)), "array"));
  else f.assign(result, rv.array(elem, lowerOperands(cx, leading.map(valueOfPart))));
  for (const part of startsWithCopy ? others : rest) {
    const value = lowerExpr(cx, part.value);
    if (part.kind === "item") f.eval(rv.rt("seq.push", [op.read(result), value], unit));
    else appendAll(cx, result, value, elem);
  }
  return op.read(result);
}

function appendAll(cx: FnCx, to: Place, from: Operand, elem: TyId): void {
  const { types, tys } = cx.shared;
  const source = types.get(operandType(from));
  // `...[]` has no element.
  if (source.kind === "tuple" || types.elementType(operandType(from)) === types.never) return;
  const given = types.elementType(operandType(from)) ?? bug("a spread of a value that is no array");
  cx.f.forEach({ item: "item", binding: tys.facts.copy(given) ? "value" : "ref", source: from }, (item) => {
    cx.f.eval(rv.rt("seq.push", [op.read(to), convert(cx, cx.f.read(item), elem)], types.unit));
  });
}

export function lowerTuple(cx: FnCx, expr: HirTupleExpr): Operand {
  return lowerTupleOf(cx, cx.ty(expr), expr.elems);
}

function lowerTupleOf(cx: FnCx, ty: TyId, elems: readonly HirExpr[]): Operand {
  const values = lowerOperands(cx, elems);
  // A tuple whose elements have one type is a fixed array.
  return cx.temp(ty, cx.shared.types.get(ty).kind === "fixed" ? rv.fixed(ty, values) : rv.tuple(ty, values));
}

function valueOfPart({ value }: HirArrayPart): HirExpr {
  return value;
}
