// Which conversions a `coerce` and a `narrow` node may stand for. The frontend asks the
// same questions when it inserts the nodes.

import { unreachable } from "../support/assert.ts";
import type { ShapeId, TyId } from "../support/ids.ts";
import type { EnumDef, FieldDef, UnionDef, UnionVariant } from "../types/defs.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue } from "../types/keys.ts";
import { isInteger, type Ty } from "../types/ty.ts";
import type { HirCoerceKind, HirNarrowKind } from "./nodes.ts";
import { TypeQuery } from "./verify-types.ts";

/** In the order `findCoercion` tries them. */
const COERCE_KINDS = [
  "from-never",
  "newtype-wrap",
  "newtype-unwrap",
  "map-option",
  "some",
  "int-widen",
  "int-to-float",
  "float-widen",
  "enum-widen",
  "enum-to-str",
  "enum-to-int",
  "fixed-to-array",
  "cap-to-plain",
  "plain-to-cap",
  "widen-object",
  "variant-to-union",
  "union-widen",
  "to-view",
  "map-array",
  "map-fixed",
  "map-tuple",
  "to-constraint",
] as const satisfies readonly HirCoerceKind[];

const NARROW_KINDS = ["never", "some", "variant", "subunion", "subenum", "int-to-enum", "str-to-enum", "map-array"] as const satisfies readonly HirNarrowKind[];

type Nothing<T extends never> = T;
/** These fail to compile while a kind is missing from the lists above. */
export type MissingCoerceKinds = Nothing<Exclude<HirCoerceKind, (typeof COERCE_KINDS)[number]>>;
export type MissingNarrowKinds = Nothing<Exclude<HirNarrowKind, (typeof NARROW_KINDS)[number]>>;

/** The constraint of a type parameter; any other type, and a parameter without one, itself. */
export type ConstraintOf = (ty: TyId) => TyId;

const noConstraint: ConstraintOf = (ty) => ty;

/**
 * Whether `coerce` of kind `how` takes a value of type `from` to type `to`.
 *
 * `how` is the step that builds a value of `to`. The kinds that build a container (`some`,
 * `newtype-wrap`, `plain-to-cap`, `fixed-to-array`, `widen-object`, `variant-to-union`,
 * `union-widen` and the `map-…` kinds) admit any legal coercion of the parts: `i32` to
 * `option(f64)` is `some`, over an `int-to-float`. The other kinds are one step, and a
 * further step is a second node. `bool` is the set of both booleans, so `enum-widen` and the
 * narrowing `subenum` relate it to the type of `true`. Two equal types need no coercion, so
 * none is legal. A function type converts to no other function type.
 *
 * `constraintOf` is for code with type parameters in scope. After monomorphisation no type
 * contains one.
 */
export function coercionIsLegal(types: TypeInterner, how: HirCoerceKind, from: TyId, to: TyId, constraintOf: ConstraintOf = noConstraint): boolean {
  return new Coercions(types, constraintOf).legal(how, from, to);
}

/** The kind of the coercion from `from` to `to`, or null when the types are equal or none exists. */
export function findCoercion(types: TypeInterner, from: TyId, to: TyId, constraintOf: ConstraintOf = noConstraint): HirCoerceKind | null {
  return new Coercions(types, constraintOf).find(from, to);
}

/** Whether `narrow` of kind `how` takes a value of type `from` to type `to`. Each narrowing is one step. */
export function narrowIsLegal(types: TypeInterner, how: HirNarrowKind, from: TyId, to: TyId): boolean {
  return isNarrowing(new TypeQuery(types), how, from, to);
}

/** The kind of the narrowing from `from` to `to`, or null when the types are equal or none exists. */
export function findNarrowing(types: TypeInterner, from: TyId, to: TyId): HirNarrowKind | null {
  const q = new TypeQuery(types);
  return NARROW_KINDS.find((how) => isNarrowing(q, how, from, to)) ?? null;
}

class Coercions {
  private readonly q: TypeQuery;
  /**
   * Pairs of shapes that are under comparison or that converted. Meeting a pair below
   * itself means the cycle of a recursive type: it converts if nothing else in the cycle
   * fails.
   */
  private readonly assumed: { readonly from: ShapeId; readonly to: ShapeId }[] = [];

  constructor(
    types: TypeInterner,
    private readonly constraintOf: ConstraintOf,
  ) {
    this.q = new TypeQuery(types);
  }

  find(from: TyId, to: TyId): HirCoerceKind | null {
    return COERCE_KINDS.find((how) => this.legal(how, from, to)) ?? null;
  }

  legal(how: HirCoerceKind, from: TyId, to: TyId): boolean {
    if (from === to) return false;
    const { q } = this;
    const source = q.get(from);
    const target = q.get(to);
    // `never` converts to every type in one step, whatever the target is built from.
    if (source.kind === "never") return how === "from-never";
    switch (how) {
      case "from-never":
        return false;
      case "some":
        return target.kind === "option" && !(source.kind === "option" && source.absent === target.absent) && this.converts(from, target.inner);
      case "int-widen":
        return isInteger(source) && isInteger(target) && holdsEvery(source, target);
      case "int-to-float":
        return isInteger(source) && target.kind === "float";
      case "float-widen":
        return source.kind === "float" && target.kind === "float" && source.bits < target.bits;
      case "enum-widen":
        return isSubset(q.literals(from), q.literals(to));
      case "enum-to-str":
        return source.kind === "enum" && target.kind === "str" && isStringEnum(q.types.enumDef(source.def));
      case "enum-to-int":
        return source.kind === "enum" && isInteger(target) && q.types.enumDef(source.def).variants.every((v) => typeof v === "number" && fits(v, target));
      case "newtype-wrap":
        // A value in another unit is no value of this one: `Deg` to `Px` is two conversions.
        return target.kind === "newtype" && (source.kind === "newtype" ? q.types.newtype(target.def).base === from : this.converts(from, q.types.newtype(target.def).base));
      case "newtype-unwrap":
        return source.kind === "newtype" && q.types.newtype(source.def).base === to;
      case "fixed-to-array":
        if (target.kind !== "array") return false;
        if (source.kind === "fixed") return this.converts(source.elem, target.elem);
        // `[]`: the fixed array of length 0 is the empty tuple.
        return source.kind === "tuple" && source.elems.length === 0;
      case "cap-to-plain":
        return source.kind === "cap" && source.inner === to;
      case "plain-to-cap":
        return target.kind === "cap" && source.kind !== "cap" && this.converts(from, target.inner);
      case "widen-object":
        return source.kind === "object" && target.kind === "object" && this.shapeConverts(source.shape, target.shape);
      case "variant-to-union":
        return source.kind === "object" && target.kind === "union" && this.isMember(source.shape, q.types.unionDef(target.def));
      case "union-widen":
        return source.kind === "union" && target.kind === "union" && this.unionConverts(q.types.unionDef(source.def), q.types.unionDef(target.def));
      case "to-view":
        return target.kind === "view" && q.isShown(from);
      case "map-option":
        return source.kind === "option" && target.kind === "option" && source.absent === target.absent && this.converts(source.inner, target.inner);
      case "map-array":
        return source.kind === "array" && target.kind === "array" && this.converts(source.elem, target.elem);
      case "map-fixed":
        return source.kind === "fixed" && target.kind === "fixed" && source.len === target.len && this.converts(source.elem, target.elem);
      case "map-tuple": {
        // A tuple whose converted elements are of one type has a `fixed` type, and the reverse.
        if (source.kind !== "tuple" && target.kind !== "tuple") return false;
        const elems = q.tupleElems(from);
        const targets = q.tupleElems(to);
        if (elems === null || targets === null || elems.length !== targets.length) return false;
        return elems.every((elem, i) => {
          const into = targets[i];
          return into !== undefined && this.converts(elem, into);
        });
      }
      case "to-constraint": {
        const bound = this.constraintOf(from);
        // The kinds that build a container take a type parameter as they take any other part.
        return bound !== from && this.converts(bound, to) && !COERCE_KINDS.some((other) => other !== how && this.legal(other, from, to));
      }
      default:
        return unreachable(how, "coercion");
    }
  }

  private converts(from: TyId, to: TyId): boolean {
    return from === to || this.find(from, to) !== null;
  }

  /**
   * Every property of the target comes from the source. An optional property the source
   * type does not have is absent in the result, as TypeScript assignability permits.
   *
   * A class takes the instances of the same class only, which can have other type
   * arguments: a method runs on a value its class made. A record takes an instance of a
   * class as it takes any object with the properties.
   */
  private shapeConverts(from: ShapeId, to: ShapeId): boolean {
    if (from === to) return true;
    if (this.q.types.isClass(to) && !this.q.types.isSameDeclaration(from, to)) return false;
    if (this.assumed.some((pair) => pair.from === from && pair.to === to)) return true;
    const mark = this.assumed.length;
    this.assumed.push({ from, to });
    const sources = this.q.fields(from);
    const ok = this.q.fields(to).every((target) => {
      const source = sources.find((f) => f.name === target.name);
      return source === undefined ? target.optional : this.fieldConverts(source, target);
    });
    // Pairs that were found below this one may have relied on it.
    if (!ok) this.assumed.length = mark;
    return ok;
  }

  private fieldConverts(source: FieldDef, target: FieldDef): boolean {
    const from = this.payload(source);
    const to = this.payload(target);
    return (to.absent || !from.absent) && this.converts(from.ty, to.ty);
  }

  /** An optional property and a required one of type `T | undefined` hold the same values. */
  private payload(field: FieldDef): { readonly ty: TyId; readonly absent: boolean } {
    const inner = this.q.optionInner(field.ty);
    return { ty: inner ?? field.ty, absent: field.optional || inner !== null };
  }

  private isMember(shape: ShapeId, union: UnionDef): boolean {
    if (union.variants.some((v) => v.shape === shape)) return true;
    const member = this.memberByTag(shape, union);
    return member !== null && this.shapeConverts(shape, member.shape);
  }

  /** The member whose tag is the one value of the discriminant in `shape`. */
  private memberByTag(shape: ShapeId, union: UnionDef): UnionVariant | null {
    const field = this.q.fields(shape).find((f) => f.name === union.discriminant);
    if (field === undefined || field.optional) return null;
    const literal = this.q.enumDef(field.ty);
    const tag = literal?.variants.length === 1 ? literal.variants[0] : undefined;
    return union.variants.find((v) => v.tag === tag) ?? null;
  }

  private unionConverts(from: UnionDef, to: UnionDef): boolean {
    return from.variants.every((v) => this.isMember(v.shape, to));
  }
}

function isNarrowing(q: TypeQuery, how: HirNarrowKind, from: TyId, to: TyId): boolean {
  if (from === to) return false;
  const source = q.get(from);
  const target = q.get(to);
  switch (how) {
    case "some":
      return isPartOfOption(q, source, to);
    case "variant":
      return source.kind === "union" && target.kind === "object" && hasMember(q.types.unionDef(source.def), target.shape);
    case "subunion": {
      if (source.kind !== "union" || target.kind !== "union") return false;
      const all = q.types.unionDef(source.def);
      return q.types.unionDef(target.def).variants.every((v) => hasMember(all, v.shape));
    }
    case "subenum":
      return isSubset(q.literals(to), q.literals(from));
    case "never":
      return target.kind === "never";
    case "int-to-enum":
      return isInteger(source) && target.kind === "enum" && q.types.enumDef(target.def).variants.every((v) => typeof v === "number");
    case "str-to-enum":
      return source.kind === "str" && target.kind === "enum" && isStringEnum(q.types.enumDef(target.def));
    case "map-array":
      return source.kind === "array" && target.kind === "array" && NARROW_KINDS.some((k) => isNarrowing(q, k, source.elem, target.elem));
    default:
      return unreachable(how, "narrowing");
  }
}

/** Whether `to` is the option without one of its absent values or without both. */
function isPartOfOption(q: TypeQuery, source: Ty, to: TyId): boolean {
  if (source.kind !== "option") return false;
  if (source.inner === to) return true;
  const inner = q.get(source.inner);
  // `T | null | undefined` is an option in an option. Without `null` it is `T | undefined`.
  if (source.absent !== "undefined") return false;
  if (inner.kind === "null") return q.is(to, "unit");
  return inner.kind === "option" && (inner.inner === to || q.optionInner(to) === inner.inner);
}

function hasMember(union: UnionDef, shape: ShapeId): boolean {
  return union.variants.some((v) => v.shape === shape);
}

function isSubset(small: readonly LiteralValue[] | null, large: readonly LiteralValue[] | null): boolean {
  return small !== null && large !== null && small.every((v) => large.includes(v));
}

function isStringEnum(def: EnumDef): boolean {
  return def.variants.every((v) => typeof v === "string");
}

// Integer ranges

type IntTy = Extract<Ty, { readonly kind: "int" | "usize" }>;

interface IntRange {
  readonly min: bigint;
  readonly max: bigint;
}

/** `usize` has 32 or 64 bits: a value must fit in 32, and a holder must take 64. */
function rangeOf(ty: IntTy, usizeBits: 32 | 64): IntRange {
  const bits = BigInt(ty.kind === "usize" ? usizeBits : ty.bits);
  const signed = ty.kind === "int" && ty.signed;
  return signed ? { min: -(1n << (bits - 1n)), max: (1n << (bits - 1n)) - 1n } : { min: 0n, max: (1n << bits) - 1n };
}

function holdsEvery(source: IntTy, target: IntTy): boolean {
  const from = rangeOf(source, 64);
  const to = rangeOf(target, 32);
  return to.min <= from.min && from.max <= to.max;
}

function fits(value: number, ty: IntTy): boolean {
  return Number.isInteger(value) && integerFits(BigInt(value), ty);
}

/** Whether an integer type holds the value on every target. */
export function integerFits(value: bigint, ty: IntTy): boolean {
  const { min, max } = rangeOf(ty, 32);
  return min <= value && value <= max;
}
