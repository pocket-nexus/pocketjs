/**
 * Conversions of values between types of MIR.
 *
 * A conversion that builds a container converts the parts as well: `i32` to `option(f64)` is
 * a `some` over a cast. The steps follow from the two types (`findCoercion`), so one function
 * serves the `coerce` nodes and the parts below them. A function inside a type does not get
 * in the way: both sides have the sum of one closure class there.
 *
 * A conversion reads its operand once per part and writes nothing. A value of the source
 * type that is not used again is moved apart by the ownership pass.
 */

import type { HirCoerceKind } from "../hir/nodes.ts";
import { findCoercion } from "../hir/verify-coerce.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { MirConst, Operand, Place } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { expectKind } from "../types/ty.ts";
import type { FnCx } from "./context.ts";
import { elementAt, literalsOf, mapElements, mapLiteral, placeOfValue } from "./coerce-parts.ts";
import { asSameObject } from "./notes.ts";
import { unsupported } from "./unsupported.ts";

/** The value in another type. The types have a conversion, or are equal. */
export function convert(cx: FnCx, value: Operand, to: TyId): Operand {
  const from = operandType(value);
  if (from === to) return value;
  const how = findCoercion(cx.shared.types, from, to) ?? bug("a value has no conversion to the type of the place it goes to");
  return convertBy(cx, how, value, to);
}

/** One conversion, with those of the parts below it. */
export function convertBy(cx: FnCx, how: HirCoerceKind, value: Operand, to: TyId): Operand {
  return asSameObject(cx, value, to, () => converted(cx, how, value, to));
}

function converted(cx: FnCx, how: HirCoerceKind, value: Operand, to: TyId): Operand {
  const { types } = cx.shared;
  const { f } = cx;
  switch (how) {
    case "some": {
      const { inner } = expectKind(types.get(to), "option");
      return cx.temp(to, rv.some(to, convert(cx, value, inner)));
    }
    case "int-widen":
    case "int-to-float":
    case "float-widen":
    case "enum-to-int":
      return cast(cx, value, to);
    case "enum-widen":
      return mapLiteral(cx, value, to, () => bug("an enum has every variant of the one that widens to it"));
    case "enum-to-str": {
      const known = value.kind === "const" && value.value.kind === "enum" ? literalsOf(cx, value.ty)[value.value.variant] : undefined;
      return known === undefined ? cx.temp(to, rv.rt("text.enumName", [value], to)) : f.str(String(known));
    }
    case "newtype-wrap": {
      // A newtype over a type with functions has the form of its base.
      const wrapped = types.get(to);
      return wrapped.kind === "newtype" ? cx.temp(to, rv.newtype(to, convert(cx, value, types.newtype(wrapped.def).base))) : convert(cx, value, to);
    }
    case "newtype-unwrap":
      return types.get(operandType(value)).kind === "newtype" ? unwrap(cx, value) : value;
    case "fixed-to-array": {
      const { elem } = expectKind(types.get(to), "array");
      return cx.temp(to, rv.array(elem, elements(cx, value).map((item) => convert(cx, item, elem))));
    }
    case "cap-to-plain": {
      const isText = types.get(to).kind === "str";
      return cx.temp(to, rv.rt(isText ? "text.format" : "seq.fromCap", [value], to));
    }
    case "plain-to-cap": {
      const { inner } = expectKind(types.get(to), "cap");
      const isText = types.get(inner).kind === "str";
      return cx.temp(to, rv.rt(isText ? "text.toCap" : "seq.toCap", [convert(cx, value, inner)], to));
    }
    case "widen-object":
      return widenObject(cx, placeOfValue(cx, value), to);
    case "variant-to-union":
      return intoUnion(cx, value, to);
    case "union-widen": {
      const from = placeOfValue(cx, value);
      const result = cx.slot(to);
      const names = cx.shared.b.types.unions.get(expectKind(types.get(from.ty), "union").def).variantNames;
      const arms = names.map((name) => ({
        pattern: { kind: "variant" as const, name },
        body: () => f.assign(result, rv.use(convert(cx, op.read(f.project(from, proj.variant(name))), to))),
      }));
      f.match(from, arms, { exhaustive: true });
      return op.read(result);
    }
    case "map-option": {
      if (value.kind === "const") return op.none(to);
      const { inner } = expectKind(types.get(to), "option");
      const result = cx.slot(to);
      f.match(
        value.place,
        [
          { pattern: { kind: "some" }, body: () => f.assign(result, rv.some(to, convert(cx, op.read(f.project(value.place, proj.some)), inner))) },
          { pattern: { kind: "none" }, body: () => f.assign(result, rv.use(op.none(to))) },
        ],
        { exhaustive: true },
      );
      return op.read(result);
    }
    case "map-array":
      return mapElements(cx, placeOfValue(cx, value), to, (item, elem) => convert(cx, item, elem));
    case "map-fixed":
    case "map-tuple":
      return rebuild(cx, elements(cx, value), to);
    case "to-constraint":
      return bug("monomorphisation has replaced the type parameters");
    case "from-never":
      // The evaluation of the value does not complete. The local is never read.
      f.trap("unreachable");
      return op.read(cx.slot(to));
    case "to-view":
      return unsupported("a value as a view");
    default:
      return unreachable(how, "conversion");
  }
}

/** The value inside every newtype around it. */
export function unwrapAll(cx: FnCx, value: Operand): Operand {
  return cx.shared.types.get(operandType(value)).kind === "newtype" ? unwrapAll(cx, unwrap(cx, value)) : value;
}

function unwrap(cx: FnCx, value: Operand): Operand {
  return op.read(cx.f.project(placeOfValue(cx, value), proj.inner));
}

function cast(cx: FnCx, value: Operand, to: TyId): Operand {
  const ty = cx.shared.types.get(to);
  const known = value.kind === "const" ? numberOf(cx, value.value, value.ty) : null;
  // A float literal is exact here or has the rounding of the cast.
  if (known !== null) return ty.kind === "float" ? op.float(ty.bits === 32 ? Math.fround(Number(known)) : Number(known), to) : op.int(known, to);
  return cx.temp(to, rv.cast(value, to));
}

/** The integer a constant is; null for a float. */
function numberOf(cx: FnCx, value: MirConst, ty: TyId): bigint | null {
  if (value.kind === "int") return value.value;
  const literal = value.kind === "enum" ? literalsOf(cx, ty)[value.variant] : undefined;
  return typeof literal === "number" ? BigInt(literal) : null;
}

/** An object with the properties of another type, from those of the object at `from`. */
function widenObject(cx: FnCx, from: Place, to: TyId): Operand {
  const { types, b } = cx.shared;
  const source = expectKind(types.get(from.ty), "object").shape;
  const { fields } = b.types.structs.get(expectKind(types.get(to), "object").shape);
  const values = fields.map(({ name, ty }): readonly [string, Operand] => {
    // An optional property the source type does not have is absent.
    if (types.fieldOf(source, name) === undefined) return [name, op.none(ty)];
    return [name, convert(cx, op.read(cx.f.project(from, proj.field(name))), ty)];
  });
  return cx.temp(to, rv.struct(to, values));
}

/** An object as a value of a union that has its shape as a member, or one with the same discriminant. */
function intoUnion(cx: FnCx, value: Operand, to: TyId): Operand {
  const { types, b } = cx.shared;
  const { def } = expectKind(types.get(to), "union");
  const { discriminant, variants } = types.unionDef(def);
  const { shape } = expectKind(types.get(operandType(value)), "object");
  const isSame = variants.findIndex((variant) => variant.shape === shape);
  const index = isSame >= 0 ? isSame : variants.findIndex(({ tag }) => tag === tagOf(cx, shape, discriminant));
  const member = variants[index];
  const name = b.types.unions.get(def).variantNames[index];
  if (member === undefined || name === undefined) return bug("a union has no member for an object");
  return cx.temp(to, rv.union(to, name, convert(cx, value, types.object(member.shape))));
}

/** The one value a discriminant has in a shape. */
function tagOf(cx: FnCx, shape: Parameters<FnCx["shared"]["types"]["fieldOf"]>[0], discriminant: string) {
  const field = cx.shared.types.fieldOf(shape, discriminant) ?? bug("a member of a union has no discriminant");
  return literalsOf(cx, field.ty)[0];
}

/** The elements of a tuple or a fixed array, as places. */
function elements(cx: FnCx, value: Operand): readonly Operand[] {
  const from = placeOfValue(cx, value);
  const ty = cx.shared.types.get(from.ty);
  const count = ty.kind === "tuple" ? ty.elems.length : expectKind(ty, "fixed").len;
  return Array.from({ length: count }, (_, i) => op.read(elementAt(cx, from, i)));
}

function rebuild(cx: FnCx, items: readonly Operand[], to: TyId): Operand {
  const ty = cx.shared.types.get(to);
  if (ty.kind === "fixed") return cx.temp(to, rv.fixed(to, items.map((item) => convert(cx, item, ty.elem))));
  const { elems } = expectKind(ty, "tuple");
  return cx.temp(to, rv.tuple(to, items.map((item, i) => convert(cx, item, elems[i] ?? bug("a tuple with an element of no type")))));
}
