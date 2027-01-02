import { bug } from "../support/assert.ts";
import type { DefId, EnumId, NewtypeId, ShapeId, SumId, TyId, UnionId, UnitId } from "../support/ids.ts";

export type IntBits = 8 | 16 | 32 | 64;
export type FloatBits = 32 | 64;
export type CellAccess = "read" | "write" | "readwrite";
export type CellFlavor = "solid-signal" | "solid-memo" | "vue-ref" | "vue-shallow-ref" | "vue-computed" | "vue-reactive" | "context";

/** The absent values of JavaScript. */
export type Absence = "undefined" | "null";

/**
 * The structure of one type. Values are owned by a TypeInterner and referred to by TyId;
 * two types are equal exactly when their ids are.
 */
export type Ty =
  | { readonly kind: "error" }
  | { readonly kind: "never" }
  /** `void`, and `undefined` alone. */
  | { readonly kind: "unit" }
  /** `null` alone. */
  | { readonly kind: "null" }
  | { readonly kind: "bool" }
  | { readonly kind: "int"; readonly bits: IntBits; readonly signed: boolean }
  | { readonly kind: "usize" }
  | { readonly kind: "float"; readonly bits: FloatBits }
  | { readonly kind: "str" }
  /**
   * A closed set of string, number and boolean literals. A literal type is an enum of one
   * variant. The set of both booleans alone is `bool`.
   */
  | { readonly kind: "enum"; readonly def: EnumId }
  | { readonly kind: "newtype"; readonly def: NewtypeId }
  | { readonly kind: "array"; readonly elem: TyId }
  /** A homogeneous tuple `[T, T, T]`. The length is at least 1. */
  | { readonly kind: "fixed"; readonly elem: TyId; readonly len: number }
  /** Empty, or with at least two different element types: any other tuple is `fixed`. */
  | { readonly kind: "tuple"; readonly elems: readonly TyId[] }
  /**
   * `T | undefined` or `T | null`. With both absent values `undefined` is the outer one, so a
   * set of values has one type: `T | null | undefined` is an option of `undefined` around an
   * option of `null`, and `null | undefined` is an option of `undefined` around `null`. The
   * inner type is never unit or never, and is no option but in the first of these.
   */
  | { readonly kind: "option"; readonly inner: TyId; readonly absent: Absence }
  | { readonly kind: "object"; readonly shape: ShapeId }
  | { readonly kind: "union"; readonly def: UnionId }
  /** `Cap<string | T[], N>`. The inner type is str, an array or, in HIR, a type parameter. */
  | { readonly kind: "cap"; readonly inner: TyId; readonly capacity: number }
  /** For an async function `ret` is the awaited type, not the promise. */
  | { readonly kind: "fn"; readonly params: readonly TyId[]; readonly ret: TyId; readonly async: boolean }
  /** A reference to reactive storage. */
  | { readonly kind: "cell"; readonly inner: TyId; readonly access: CellAccess; readonly flavor: CellFlavor }
  /** `JSX.Element` and slot content. */
  | { readonly kind: "view" }
  /** A handle to a mounted UI node. */
  | { readonly kind: "noderef" }
  /** A started async function. */
  | { readonly kind: "task"; readonly result: TyId }
  /** A type parameter. Instantiation removes it. */
  | { readonly kind: "param"; readonly def: DefId }
  /**
   * MIR only. A sum type the compiler generates: a closure set, a cell set or a task
   * state. Its variants are in `MirProgram.types.sums`, not in the interner.
   */
  | { readonly kind: "sum"; readonly def: SumId }
  /** MIR only. The reference of one instance of a unit: no heap memory, copied freely. */
  | { readonly kind: "unitref"; readonly unit: UnitId }
  /** MIR only. The reference of an instance of any unit: its slot and generation, copied freely. */
  | { readonly kind: "instance" }
  /** MIR only. The storage of one unit instance: the type of a place, never of a value. */
  | { readonly kind: "unitdata"; readonly unit: UnitId };

export type TyKind = Ty["kind"];
export type TyOf<K extends TyKind> = Extract<Ty, { readonly kind: K }>;

export function isKind<K extends TyKind>(ty: Ty, kind: K): ty is TyOf<K> {
  return ty.kind === kind;
}

/** Narrows a type whose kind an earlier stage has established. */
export function expectKind<K extends TyKind>(ty: Ty, kind: K): TyOf<K> {
  return isKind(ty, kind) ? ty : bug(`expected a type of kind "${kind}", found "${ty.kind}"`);
}

export function isInteger(ty: Ty): ty is TyOf<"int" | "usize"> {
  return ty.kind === "int" || ty.kind === "usize";
}

export function isNumeric(ty: Ty): ty is TyOf<"int" | "usize" | "float"> {
  return isInteger(ty) || ty.kind === "float";
}

/** Reactive references, view content and tasks: they denote program state, not a value. */
export function isNonData(ty: Ty): ty is TyOf<"cell" | "view" | "task"> {
  return ty.kind === "cell" || ty.kind === "view" || ty.kind === "task";
}

/** Kinds the lowering to MIR introduces: no type of a source program has one. */
export function isMirOnlyKind(kind: TyKind): kind is "sum" | "unitref" | "instance" | "unitdata" {
  return kind === "sum" || kind === "unitref" || kind === "instance" || kind === "unitdata";
}

/** A place can have the type, a value cannot. */
export function isPlaceOnly(ty: Ty): ty is TyOf<"unitdata"> {
  return ty.kind === "unitdata";
}
