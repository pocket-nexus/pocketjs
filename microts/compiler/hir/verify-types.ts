// Questions the HIR verifier asks about types. None of them interns a type, so that
// verifying a program leaves the numbering of the type table as it was.

import { CompilerBug, unreachable } from "../support/assert.ts";
import type { DefId, ShapeId, TyId } from "../support/ids.ts";
import type { EnumDef, FieldDef, UnionDef } from "../types/defs.ts";
import { presentPart } from "../types/absence.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue } from "../types/keys.ts";
import { type CellAccess, type CellFlavor, isInteger, isKind, isMirOnlyKind, isNumeric, type Ty, type TyKind, type TyOf } from "../types/ty.ts";

/** What makes a type unusable in HIR, itself or through a part of it. */
export type TypeDefect =
  /** A diagnostic was reported where the type was lowered. */
  | "error"
  /** A kind that exists in MIR only, such as `sum`. */
  | "mir-only"
  /** A nominal shape that was reserved and not defined. */
  | "undefined-shape"
  /** An id that is in no table: of the type or of something it is built from. */
  | "unknown";

interface TypeContent {
  readonly defect: TypeDefect | null;
  readonly params: ReadonlySet<DefId>;
}

/** The set of both booleans has the type `bool`; each alone, or with other literals, is an enum. */
const BOOLEANS: readonly LiteralValue[] = [false, true];

export class TypeQuery {
  private readonly contents = new Map<TyId, TypeContent>();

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
  defect(id: TyId): TypeDefect | null {
    return this.content(id).defect;
  }

  /** The type parameters a type without a defect depends on. */
  params(id: TyId): ReadonlySet<DefId> {
    return this.content(id).params;
  }

  private content(id: TyId): TypeContent {
    let known = this.contents.get(id);
    if (known === undefined) {
      known = inTables(() => this.scan(id)) ?? { defect: "unknown", params: new Set() };
      this.contents.set(id, known);
    }
    return known;
  }

  private scan(root: TyId): TypeContent {
    const params = new Set<DefId>();
    // The iteration visits the entries that are added while it runs.
    const types = new Set([root]);
    for (const id of types) {
      const ty = this.get(id);
      if (isMirOnlyKind(ty.kind)) return { defect: "mir-only", params };
      switch (ty.kind) {
        case "error":
          return { defect: "error", params };
        case "param":
          params.add(ty.def);
          break;
        // For these two `TypeInterner.children` interns the types of optional fields and of members.
        case "object":
          if (!this.addShape(ty.shape, types)) return { defect: "undefined-shape", params };
          break;
        case "union":
          if (!this.types.unionDef(ty.def).variants.every((v) => this.addShape(v.shape, types))) return { defect: "undefined-shape", params };
          break;
        default:
          // `children` knows the parts of every kind.
          for (const part of this.types.children(id)) types.add(part);
      }
    }
    return { defect: null, params };
  }

  /** Adds what a shape is built from and returns whether the shape is defined. */
  private addShape(shape: ShapeId, types: Set<TyId>): boolean {
    if (!this.types.isShapeDefined(shape)) return false;
    for (const field of this.fields(shape)) types.add(field.ty);
    for (const arg of this.types.shapeDecl(shape)?.args ?? []) types.add(arg);
    return true;
  }

  /** Whether the id names a shape with fields. */
  isShape(id: ShapeId): boolean {
    return inTables(() => this.types.isShapeDefined(id)) ?? false;
  }

  // Options

  // A missing argument, property or element is `undefined`. `null` is a value an author
  // stores, and a part of the type `T` below.

  /** `T` of a type `T | undefined`; null for a type that does not admit `undefined` beside other values. */
  optionInner(id: TyId): TyId | null {
    const option = this.as(id, "option");
    return option?.absent === "undefined" ? option.inner : null;
  }

  withoutOption(id: TyId): TyId {
    return this.optionInner(id) ?? id;
  }

  /** `id` is the type `inner | undefined`, as `TypeInterner.option` normalises it. */
  isOptionOf(id: TyId, inner: TyId): boolean {
    const { kind } = this.get(inner);
    if (kind === "unit" || kind === "never") return this.is(id, "unit");
    return id === inner ? this.optionInner(id) !== null : this.optionInner(id) === inner;
  }

  /** The type without `undefined` and `null`; `never` for a type that has no other value. */
  presentPart(id: TyId): TyId {
    return inTables(() => presentPart(this.types, id)) ?? this.types.error;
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

  /** The literals of a closed set: the variants of an enum, or both booleans for `bool`. */
  literals(id: TyId): readonly LiteralValue[] | null {
    return this.is(id, "bool") ? BOOLEANS : (this.enumDef(id)?.variants ?? null);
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

  /** A function that is not async, with `count` parameters of any type. */
  fnOf(id: TyId, count: number): TyOf<"fn"> | null {
    const fn = this.as(id, "fn");
    return fn !== null && !fn.async && fn.params.length === count ? fn : null;
  }

  /** `inner`, or the type of an `inner` that can be absent. */
  isMaybe(id: TyId, inner: TyId): boolean {
    return id === inner || this.isOptionOf(id, inner);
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

  /** `T` of a context object `cell(T, read, context)`. */
  contextValue(id: TyId): TyId | null {
    const cell = this.as(id, "cell");
    return cell !== null && cell.flavor === "context" && cell.access === "read" ? cell.inner : null;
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
    const inner = this.presentPart(id);
    // `null | undefined` has two values, which are told apart as the absent ones of any option.
    if (inner === this.types.never) return this.is(id, "option");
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

  /** A number, a string or one of a set of names, also below a newtype: what a style property and a host attribute hold. */
  isScalar(id: TyId): boolean {
    const ty = this.get(this.underlying(id));
    return isNumeric(ty) || ty.kind === "str" || ty.kind === "enum";
  }

  /** The sources of `to-view`: a string or a number as text, nothing for a bool or an absent value, a view, and arrays of those. */
  isShown(id: TyId): boolean {
    const ty = this.get(id);
    switch (ty.kind) {
      case "view":
      case "str":
      case "bool":
        return true;
      case "option":
        return this.isShown(ty.inner);
      case "array":
        return this.isShown(ty.elem);
      default:
        // No other type has a form on the screen.
        return isNumeric(ty);
    }
  }

  /** `String(value)` is defined by the value: it denotes no function, program state or object without a text form. */
  isDisplayable(id: TyId): boolean {
    const ty = this.get(this.underlying(id));
    switch (ty.kind) {
      case "error":
      case "unit":
      case "null":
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
      case "instance":
      case "unitdata":
        return false;
      default:
        return unreachable(ty, "type");
    }
  }
}

/** The result of `read`, or null when it asks a table of the interner for an id the table does not have. */
function inTables<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof CompilerBug) return null;
    throw error;
  }
}

export function sameTypes(a: readonly TyId[] | null, b: readonly TyId[]): boolean {
  return a !== null && a.length === b.length && a.every((ty, i) => ty === b[i]);
}
