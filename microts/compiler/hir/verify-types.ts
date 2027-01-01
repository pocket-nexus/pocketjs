// Questions the HIR verifier asks about types. None of them interns a type: verifying a
// valid program leaves the numbering of the type table as it was.

import { unreachable } from "../support/assert.ts";
import type { ShapeId, TyId } from "../support/ids.ts";
import type { EnumDef, FieldDef, UnionDef } from "../types/defs.ts";
import type { TypeInterner } from "../types/interner.ts";
import { type CellAccess, type CellFlavor, isInteger, isKind, isNumeric, type Ty, type TyKind, type TyOf } from "../types/ty.ts";

/** What makes a type unusable in HIR, itself or through a part of it. */
export type TypeDefect =
  /** A diagnostic was reported where the type was lowered. */
  | "error"
  /** `sum` or `unitref`, which exist in MIR only. */
  | "mir-only"
  /** A recursive shape that was reserved and not defined. */
  | "undefined-shape";

export class TypeQuery {
  private readonly defects = new Map<TyId, TypeDefect | null>();

  constructor(readonly types: TypeInterner) {}

  get(id: TyId): Ty {
    return this.types.get(id);
  }

  is(id: TyId, kind: TyKind): boolean {
    return this.get(id).kind === kind;
  }

  as<K extends TyKind>(id: TyId, kind: K): TyOf<K> | null {
    const ty = this.get(id);
    return isKind(ty, kind) ? ty : null;
  }

  isInteger(id: TyId): boolean {
    return isInteger(this.get(id));
  }

  isNumeric(id: TyId): boolean {
    return isNumeric(this.get(id));
  }

  /** The first defect found in the type or anything it is built from. */
  defect(root: TyId): TypeDefect | null {
    let known = this.defects.get(root);
    if (known === undefined) {
      known = this.findDefect(root);
      this.defects.set(root, known);
    }
    return known;
  }

  private findDefect(root: TyId): TypeDefect | null {
    const seen = new Set([root]);
    // The iteration visits the entries that are added while it runs.
    for (const id of seen) {
      const ty = this.get(id);
      if (ty.kind === "error") return "error";
      if (ty.kind === "sum" || ty.kind === "unitref") return "mir-only";
      if (ty.kind === "object" && !this.types.isShapeDefined(ty.shape)) return "undefined-shape";
      if (ty.kind === "union" && this.types.unionDef(ty.def).variants.some((v) => !this.types.isShapeDefined(v.shape))) return "undefined-shape";
      for (const part of this.types.children(id)) seen.add(part);
    }
    return null;
  }

  // Options

  /** `T` of an `option(T)`; null for a type that is not an option. */
  optionInner(id: TyId): TyId | null {
    return this.as(id, "option")?.inner ?? null;
  }

  withoutOption(id: TyId): TyId {
    return this.optionInner(id) ?? id;
  }

  /** `id` is the type `inner | undefined`, as `TypeInterner.option` normalises it. */
  isOptionOf(id: TyId, inner: TyId): boolean {
    const { kind } = this.get(inner);
    if (kind === "option") return id === inner;
    if (kind === "unit" || kind === "never") return this.is(id, "unit");
    return this.optionInner(id) === inner;
  }

  /** `id` is the type of a value of the field: an option for an optional field. */
  isValueOf(id: TyId, field: FieldDef): boolean {
    return field.optional ? this.isOptionOf(id, field.ty) : id === field.ty;
  }

  // Aggregates

  /** The element type of an array, a fixed array or an array with a capacity. */
  element(id: TyId): TyId | null {
    return this.types.elementType(id) ?? null;
  }

  /** The element types of a tuple type, which is a `fixed` type when they are equal. */
  tupleElems(id: TyId): readonly TyId[] | null {
    const ty = this.get(id);
    if (ty.kind === "tuple") return ty.elems;
    return ty.kind === "fixed" ? Array.from({ length: ty.len }, () => ty.elem) : null;
  }

  /** `id` is the type of a tuple of `elems`. */
  isTupleOf(id: TyId, elems: readonly TyId[]): boolean {
    return sameTypes(this.tupleElems(id), elems);
  }

  fields(shape: ShapeId): readonly FieldDef[] {
    return this.types.shape(shape).fields;
  }

  /** The fields of an object type; null for any other type. */
  objectFields(id: TyId): readonly FieldDef[] | null {
    const ty = this.as(id, "object");
    return ty === null ? null : this.fields(ty.shape);
  }

  enumDef(id: TyId): EnumDef | null {
    const ty = this.as(id, "enum");
    return ty === null ? null : this.types.enumDef(ty.def);
  }

  unionDef(id: TyId): UnionDef | null {
    const ty = this.as(id, "union");
    return ty === null ? null : this.types.unionDef(ty.def);
  }

  // Functions, cells, tasks

  /** A function that is not async, with exactly these parameters. A null `ret` admits any result. */
  isFn(id: TyId, params: readonly TyId[], ret: TyId | null): boolean {
    const fn = this.as(id, "fn");
    return fn !== null && !fn.async && sameTypes(fn.params, params) && (ret === null || fn.ret === ret);
  }

  /** `T` of a getter `fn() → T`. */
  getterValue(id: TyId): TyId | null {
    const fn = this.as(id, "fn");
    return fn !== null && !fn.async && fn.params.length === 0 ? fn.ret : null;
  }

  isCell(id: TyId, inner: TyId, access: CellAccess, flavor: CellFlavor): boolean {
    const cell = this.as(id, "cell");
    return cell !== null && cell.inner === inner && cell.access === access && cell.flavor === flavor;
  }

  isTaskOf(id: TyId, result: TyId): boolean {
    return this.as(id, "task")?.result === result;
  }

  // Domains of operations

  /** The type below any newtype and capacity around it. */
  underlying(id: TyId): TyId {
    const ty = this.get(id);
    if (ty.kind === "newtype") return this.underlying(this.types.newtype(ty.def).base);
    return ty.kind === "cap" ? this.underlying(ty.inner) : id;
  }

  /**
   * `eq` and `ne` apply: scalars, strings, enums, newtypes of those and options of those.
   * A type parameter is admitted; what it stands for is known after instantiation.
   */
  isComparable(id: TyId): boolean {
    const inner = this.withoutOption(id);
    if (this.is(inner, "cap")) return false;
    const ty = this.get(this.underlying(inner));
    return isNumeric(ty) || ty.kind === "bool" || ty.kind === "str" || ty.kind === "enum" || ty.kind === "param";
  }

  /** `lt`, `le`, `gt` and `ge` apply: numbers and strings, and newtypes of those. */
  isOrdered(id: TyId): boolean {
    if (this.is(id, "cap")) return false;
    const ty = this.get(this.underlying(id));
    return isNumeric(ty) || ty.kind === "str";
  }

  /** A string, a number or a string enum: a value the UI shows as text. */
  isText(id: TyId): boolean {
    const ty = this.get(this.underlying(id));
    return isNumeric(ty) || ty.kind === "str" || ty.kind === "enum";
  }

  /** `String(value)` is defined by the value: it denotes no function, program state or object without a text form. */
  isDisplayable(id: TyId): boolean {
    const ty = this.get(this.underlying(id));
    switch (ty.kind) {
      case "error":
      case "unit":
      case "bool":
      case "int":
      case "usize":
      case "float":
      case "str":
      case "enum":
      case "param":
        return true;
      case "option":
        return this.isDisplayable(ty.inner);
      case "array":
      case "fixed":
        return this.isDisplayable(ty.elem);
      case "tuple":
        return ty.elems.every((elem) => this.isDisplayable(elem));
      case "never":
      case "newtype":
      case "cap":
      case "object":
      case "union":
      case "fn":
      case "cell":
      case "view":
      case "noderef":
      case "task":
      case "sum":
      case "unitref":
        return false;
      default:
        return unreachable(ty, "type");
    }
  }
}

export function sameTypes(a: readonly TyId[] | null, b: readonly TyId[]): boolean {
  return a !== null && a.length === b.length && a.every((ty, i) => ty === b[i]);
}
