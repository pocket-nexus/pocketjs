// Constructors for operands, rvalues, the parts of a place and dependency keys. They hold no state, so passes use them on a
// program that is past its construction as well.

import { assert } from "../support/assert.ts";
import type { CapId, CellId, FnId, MirLocalId, StaticId, TyId } from "../support/ids.ts";
import type {
  AggregateField,
  CellAccessMode,
  CloneReason,
  DepKey,
  DepStep,
  DepVia,
  MirBinaryOp,
  MirConst,
  MirUnaryOp,
  MirWait,
  Operand,
  Place,
  PlaceBase,
  Projection,
  RtStatic,
  Rvalue,
} from "./nodes.ts";
import type { RtOp } from "./rtops.ts";

export interface RtArgs {
  readonly tyArgs?: readonly TyId[];
  readonly statics?: readonly RtStatic[];
}

/** Operands. `read` is the form before ownership; the other place forms exist in the phase "owned". */
export const op = {
  constant: (value: MirConst, ty: TyId): Operand => ({ kind: "const", value, ty }),
  int: (value: number | bigint, ty: TyId): Operand => op.constant({ kind: "int", value: BigInt(value) }, ty),
  float: (value: number, ty: TyId): Operand => op.constant({ kind: "float", value }, ty),
  /** The absent value; `ty` is the option type. */
  none: (ty: TyId): Operand => op.constant({ kind: "none" }, ty),
  enumVariant: (variant: number, ty: TyId): Operand => op.constant({ kind: "enum", variant }, ty),
  /** The reference of a singleton unit; `ty` is its `unitref`. */
  singleton: (ty: TyId): Operand => op.constant({ kind: "singleton" }, ty),
  read: (place: Place): Operand => ({ kind: "read", place }),
  copy: (place: Place): Operand => ({ kind: "copy", place }),
  move: (place: Place): Operand => ({ kind: "move", place }),
  borrow: (place: Place): Operand => ({ kind: "borrow", place }),
  borrowMut: (place: Place): Operand => ({ kind: "borrowMut", place }),
};

export const rv = {
  use: (value: Operand): Rvalue => ({ kind: "use", value }),
  unary: (operator: MirUnaryOp, value: Operand): Rvalue => ({ kind: "unary", op: operator, value }),
  binary: (operator: MirBinaryOp, left: Operand, right: Operand): Rvalue => ({ kind: "binary", op: operator, left, right }),
  cast: (value: Operand, to: TyId): Rvalue => ({ kind: "cast", value, to }),
  array: (elem: TyId, items: readonly Operand[]): Rvalue => ({ kind: "array", elem, items }),
  struct: (ty: TyId, fields: readonly (readonly [name: string, value: Operand])[]): Rvalue => ({
    kind: "aggregate",
    ty,
    how: { kind: "struct" },
    fields: named(fields),
  }),
  /** `member` is the struct of the variant. */
  union: (ty: TyId, variant: string, member: Operand): Rvalue => ({
    kind: "aggregate",
    ty,
    how: { kind: "union", variant },
    fields: positional([member]),
  }),
  sum: (ty: TyId, variant: string, fields: readonly (readonly [name: string, value: Operand])[] = []): Rvalue => ({
    kind: "aggregate",
    ty,
    how: { kind: "sum", variant },
    fields: named(fields),
  }),
  tuple: (ty: TyId, items: readonly Operand[]): Rvalue => ({ kind: "aggregate", ty, how: { kind: "tuple" }, fields: positional(items) }),
  fixed: (ty: TyId, items: readonly Operand[]): Rvalue => ({ kind: "aggregate", ty, how: { kind: "fixed" }, fields: positional(items) }),
  /** `ty` is the option type. */
  some: (ty: TyId, value: Operand): Rvalue => ({ kind: "aggregate", ty, how: { kind: "some" }, fields: positional([value]) }),
  newtype: (ty: TyId, value: Operand): Rvalue => ({ kind: "aggregate", ty, how: { kind: "newtype" }, fields: positional([value]) }),
  call: (fn: FnId, args: readonly Operand[] = []): Rvalue => ({ kind: "call", fn, args }),
  rt: (operation: RtOp, args: readonly Operand[], ty: TyId, { tyArgs = [], statics = [] }: RtArgs = {}): Rvalue => ({
    kind: "rt",
    op: operation,
    tyArgs,
    statics,
    args,
    ty,
  }),
  await: (wait: MirWait): Rvalue => ({ kind: "await", wait }),
  ref: (place: Place, mutable = false): Rvalue => ({ kind: "ref", place, mutable }),
  /** The value of the place; the default value of its type stays there. */
  take: (place: Place): Rvalue => ({ kind: "take", place }),
  /** What the place held before `value` is stored in it. */
  replace: (place: Place, value: Operand): Rvalue => ({ kind: "replace", place, value }),
  clone: (value: Operand, reason: CloneReason): Rvalue => ({ kind: "clone", value, reason }),
};

export const base = {
  local: (local: MirLocalId): PlaceBase => ({ kind: "local", local }),
  cell: (cell: CellId, instance: Operand, access: CellAccessMode): PlaceBase => ({ kind: "cell", cell, instance, access }),
  cap: (cap: CapId): PlaceBase => ({ kind: "cap", cap }),
  static: (id: StaticId): PlaceBase => ({ kind: "static", static: id }),
};

export const proj = {
  field: (name: string): Projection => ({ kind: "field", name }),
  tupleField: (index: number): Projection => ({ kind: "tupleField", index }),
  index: (index: Operand): Projection => ({ kind: "index", index }),
  variant: (name: string): Projection => ({ kind: "variant", name }),
  variantField: (variant: string, field: string): Projection => ({ kind: "variantField", variant, field }),
  some: { kind: "some" } as const satisfies Projection,
  inner: { kind: "inner" } as const satisfies Projection,
  unit: (instance: Operand): Projection => ({ kind: "unit", instance }),
  cell: (cell: CellId): Projection => ({ kind: "cell", cell }),
};

/** Where the instance of a dependency is, seen from the instance that owns the reaction. */
export const via = {
  self: { kind: "self" } as const satisfies DepVia,
  /** The lexical ancestor `levels` links up. */
  up: (levels: number): DepVia => {
    assert(Number.isInteger(levels) && levels >= 1, `a lexical ancestor is at least one link up, not ${levels}`);
    return { kind: "up", levels };
  },
  singleton: { kind: "singleton" } as const satisfies DepVia,
  dynamic: { kind: "dynamic" } as const satisfies DepVia,
};

export const dep = {
  key: (cell: CellId, from: DepVia, ...path: readonly DepStep[]): DepKey => ({ cell, via: from, path }),
  field: (name: string): DepStep => ({ kind: "field", name }),
  elem: { kind: "elem" } as const satisfies DepStep,
  length: { kind: "length" } as const satisfies DepStep,
};

function named(fields: readonly (readonly [name: string, value: Operand])[]): AggregateField[] {
  return fields.map(([name, value]) => ({ name, value }));
}

function positional(items: readonly Operand[]): AggregateField[] {
  return items.map((value) => ({ name: null, value }));
}
