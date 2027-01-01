// Places: the type a projection list reaches, and whether two places can share storage.
// The builder, the ownership pass and the verifier use the same two functions.

import { bug, unreachable } from "../support/assert.ts";
import type { CapId, IndexVec, MirLocalId, TyId, UnitId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isInteger, isKind, type TyKind, type TyOf } from "../types/ty.ts";
import type { MirConst, MirLocal, MirProgram, NominalTypes, Operand, Place, PlaceBase, Projection, SumVariant } from "./nodes.ts";

/** The tables that give a place its type. A `MirProgram` and a `MirBuilder` both qualify. */
export type PlaceTables = Pick<MirProgram, "types" | "cells" | "caps" | "statics">;

export interface PlaceEnv {
  readonly interner: TypeInterner;
  readonly tables: PlaceTables;
  /** The locals of the function the place is in. */
  readonly locals: IndexVec<MirLocalId, MirLocal>;
}

export type PlaceTypeResult =
  | { readonly ok: true; readonly ty: TyId }
  | { readonly ok: false; readonly message: string };

/** What a prefix of a projection list denotes. Only "value" has a type. */
type Target =
  | { readonly kind: "value"; readonly ty: TyId }
  /** The storage of every instance of a unit, or another part of the application state. */
  | { readonly kind: "cap"; readonly cap: CapId }
  | { readonly kind: "instance"; readonly unit: UnitId }
  /** The payload of a sum variant: its fields have types, the payload has none. */
  | { readonly kind: "payload"; readonly sum: string; readonly variant: SumVariant };

/** Unwinds `typePlace` at the first projection that does not apply. */
class IllTyped {
  constructor(readonly message: string) {}
}

/**
 * The type of a place from its base and projections, or why there is none. A list that
 * stops at a capability, a unit instance or the payload of a sum variant has no type.
 */
export function typePlace(env: PlaceEnv, base: PlaceBase, proj: readonly Projection[]): PlaceTypeResult {
  try {
    const target = proj.reduce((at, step) => stepInto(env, at, step), baseTarget(env, base));
    if (target.kind === "value") return { ok: true, ty: target.ty };
    return { ok: false, message: `a place cannot end at ${describe(target)}` };
  } catch (e) {
    if (e instanceof IllTyped) return { ok: false, message: e.message };
    throw e;
  }
}

/** The type of a place that is known to be well formed; throws CompilerBug otherwise. */
export function placeType(env: PlaceEnv, base: PlaceBase, proj: readonly Projection[]): TyId {
  const result = typePlace(env, base, proj);
  return result.ok ? result.ty : bug(`ill-typed place: ${result.message}`);
}

/** A new place from a base and every projection at once. */
export function makePlace(env: PlaceEnv, base: PlaceBase, proj: readonly Projection[] = []): Place {
  return { base, proj: [...proj], ty: placeType(env, base, proj) };
}

/**
 * The place with projections appended; the argument is not changed. `variant` of a sum
 * has no type of its own and is passed together with the `field` that follows it.
 */
export function project(env: PlaceEnv, place: Place, ...projections: readonly Projection[]): Place {
  return makePlace(env, place.base, [...place.proj, ...projections]);
}

export function operandType(operand: Operand): TyId {
  return operand.kind === "const" ? operand.ty : operand.place.ty;
}

function baseTarget({ tables, locals }: PlaceEnv, base: PlaceBase): Target {
  switch (base.kind) {
    case "local":
      return value(locals.get(base.local).ty);
    case "cell":
      return value(tables.cells.get(base.cell).ty);
    case "cap":
      return { kind: "cap", cap: base.cap };
    case "static":
      return value(tables.statics.get(base.static).ty);
    default:
      return unreachable(base, "place base");
  }
}

function stepInto(env: PlaceEnv, at: Target, step: Projection): Target {
  const { interner: t, tables } = env;
  switch (step.kind) {
    case "field":
      return value(fieldType(env, at, step.name));
    case "tupleField":
      return value(valueOf(env, at, "tuple", step.kind).elems[step.index] ?? fail(`a tuple has no element ${step.index}`));
    case "index": {
      const elem = at.kind === "value" ? t.elementType(at.ty) : undefined;
      if (elem === undefined) return fail(`"index" does not apply to ${describe(at, env)}`);
      const index = t.get(operandType(step.index));
      return isInteger(index) ? value(elem) : fail(`an index has an integer type, not "${index.kind}"`);
    }
    case "variant":
      return enterVariant(env, at, step.name);
    case "some":
      return value(valueOf(env, at, "option", step.kind).inner);
    case "inner":
      return value(t.newtype(valueOf(env, at, "newtype", step.kind).def).base);
    case "unit": {
      const cap = at.kind === "cap" ? tables.caps.get(at.cap).kind : undefined;
      if (cap?.kind !== "unit") return fail(`"unit" does not apply to ${describe(at, env)}`);
      if (operandType(step.instance) !== t.unitref(cap.unit)) return fail("the instance is not a reference of the capability's unit");
      return { kind: "instance", unit: cap.unit };
    }
    case "cell": {
      if (at.kind !== "instance") return fail(`"cell" does not apply to ${describe(at, env)}`);
      const cell = tables.cells.get(step.cell);
      return cell.unit === at.unit ? value(cell.ty) : fail(`the cell "${cell.name}" belongs to another unit`);
    }
    default:
      return unreachable(step, "projection");
  }
}

function fieldType(env: PlaceEnv, at: Target, name: string): TyId {
  if (at.kind === "payload") {
    return (at.variant.fields.find((f) => f.name === name) ?? fail(`the variant "${at.sum}::${at.variant.name}" has no field "${name}"`)).ty;
  }
  const { shape } = valueOf(env, at, "object", "field");
  const struct = env.tables.types.structs.tryGet(shape) ?? fail(`the shape ${shape} has no struct`);
  return (struct.fields.find((f) => f.name === name) ?? fail(`the struct "${struct.name}" has no field "${name}"`)).ty;
}

function enterVariant(env: PlaceEnv, at: Target, name: string): Target {
  const ty = at.kind === "value" ? env.interner.get(at.ty) : undefined;
  if (ty?.kind === "sum") {
    const sum = env.tables.types.sums.get(ty.def);
    const variant = sum.variants.find((v) => v.name === name) ?? fail(`the sum "${sum.name}" has no variant "${name}"`);
    return { kind: "payload", sum: sum.name, variant };
  }
  if (ty?.kind !== "union") return fail(`"variant" does not apply to ${describe(at, env)}`);
  return value(unionMember(env.interner, env.tables.types, ty.def, name) ?? fail(`the union ${ty.def} has no variant "${name}"`));
}

/** The struct type of one member of a union, by the variant's name in the layout. */
export function unionMember(interner: TypeInterner, nominal: NominalTypes, union: TyOf<"union">["def"], name: string): TyId | undefined {
  const index = nominal.unions.tryGet(union)?.variantNames.indexOf(name) ?? -1;
  const member = interner.unionDef(union).variants[index];
  return member && interner.object(member.shape);
}

function valueOf<K extends TyKind>(env: PlaceEnv, at: Target, kind: K, step: string): TyOf<K> {
  const ty = at.kind === "value" ? env.interner.get(at.ty) : undefined;
  return ty !== undefined && isKind(ty, kind) ? ty : fail(`"${step}" does not apply to ${describe(at, env)}`);
}

function value(ty: TyId): Target {
  return { kind: "value", ty };
}

function fail(message: string): never {
  throw new IllTyped(message);
}

function describe(target: Target, env?: PlaceEnv): string {
  switch (target.kind) {
    case "value":
      return env === undefined ? "a value" : `a value of kind "${env.interner.get(target.ty).kind}"`;
    case "cap":
      return "a capability";
    case "instance":
      return "a unit instance";
    case "payload":
      return `the payload of "${target.sum}::${target.variant.name}"`;
    default:
      return unreachable(target, "place target");
  }
}

// ------------------------------------------------------------------------------------
// Overlap
// ------------------------------------------------------------------------------------

/**
 * Whether two places of one function may share storage: false only when no execution
 * makes them share any. One contains the other, or they are equal, when one projection
 * list is a prefix of the other. Two cells never overlap; two indices or two unit
 * instances do unless both are distinct constants.
 *
 * A local is compared as storage of its own: for a reference binding the caller passes
 * the place it refers to.
 */
export function placesOverlap(a: Place, b: Place): boolean {
  if (!basesOverlap(a.base, b.base)) return false;
  const left = storagePath(a);
  const right = storagePath(b);
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i++) {
    // Both lists have an entry at every position below `shared`.
    const order = compareSteps(left[i] as Projection, right[i] as Projection);
    if (order === "disjoint") return false;
    if (order === "unrelated") return true;
  }
  return true;
}

/** A `cell` base is the storage that `cap(…).unit(instance).cell(cell)` names after the reactive lowering. */
function storagePath(place: Place): readonly Projection[] {
  const { base, proj } = place;
  if (base.kind !== "cell") return proj;
  return [{ kind: "unit", instance: base.instance }, { kind: "cell", cell: base.cell }, ...proj];
}

function basesOverlap(a: PlaceBase, b: PlaceBase): boolean {
  switch (a.kind) {
    case "local":
      return b.kind === "local" && a.local === b.local;
    case "static":
      return b.kind === "static" && a.static === b.static;
    case "cap":
      return b.kind === "cell" || (b.kind === "cap" && a.cap === b.cap);
    case "cell":
      return b.kind === "cell" || b.kind === "cap";
    default:
      return unreachable(a, "place base");
  }
}

/**
 * "may-equal": the steps can select the same part, and the next steps decide.
 * "unrelated": the steps view the same storage in two ways, so what follows says nothing.
 */
type StepOrder = "may-equal" | "disjoint" | "unrelated";

function compareSteps(a: Projection, b: Projection): StepOrder {
  switch (a.kind) {
    case "field":
      return b.kind !== "field" ? "unrelated" : a.name === b.name ? "may-equal" : "disjoint";
    case "tupleField":
      return b.kind !== "tupleField" ? "unrelated" : a.index === b.index ? "may-equal" : "disjoint";
    case "index":
      return b.kind !== "index" ? "unrelated" : distinctConstants(a.index, b.index) ? "disjoint" : "may-equal";
    case "unit":
      return b.kind !== "unit" ? "unrelated" : distinctConstants(a.instance, b.instance) ? "disjoint" : "may-equal";
    case "cell":
      return b.kind !== "cell" ? "unrelated" : a.cell === b.cell ? "may-equal" : "disjoint";
    // The payloads of two variants occupy the same storage.
    case "variant":
      return b.kind === "variant" && a.name === b.name ? "may-equal" : "unrelated";
    case "some":
    case "inner":
      return b.kind === a.kind ? "may-equal" : "unrelated";
    default:
      return unreachable(a, "projection");
  }
}

function distinctConstants(a: Operand, b: Operand): boolean {
  return a.kind === "const" && b.kind === "const" && !constsEqual(a.value, b.value);
}

/** Equality of constants of one type. Floats compare by `Object.is`, so NaN equals itself. */
export function constsEqual(a: MirConst, b: MirConst): boolean {
  switch (a.kind) {
    case "bool":
    case "int":
    case "str":
      return b.kind === a.kind && a.value === b.value;
    case "float":
      return b.kind === "float" && Object.is(a.value, b.value);
    case "enum":
      return b.kind === "enum" && a.variant === b.variant;
    case "unit":
    case "none":
    case "singleton":
      return b.kind === a.kind;
    default:
      return unreachable(a, "constant");
  }
}
