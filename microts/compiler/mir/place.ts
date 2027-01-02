// Places: the type a projection list reaches, and whether two places can share storage.
// The builder, the ownership pass and the verifier use the same two functions.

import { bug, unreachable } from "../support/assert.ts";
import type { CapId, IndexVec, MirLocalId, TyId, UnionId, UnitId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { isInteger, isKind, type TyKind, type TyOf } from "../types/ty.ts";
import type { MirConst, MirLocal, MirProgram, NominalTypes, Operand, Place, PlaceBase, Projection } from "./nodes.ts";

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

/** What a prefix of a projection list denotes: everything but a bare capability has a type. */
type Target =
  | { readonly kind: "typed"; readonly ty: TyId }
  /** The storage of every instance of a unit, or another part of the application state. */
  | { readonly kind: "cap"; readonly cap: CapId };

/** Unwinds `typePlace` at the first projection that does not apply. */
class IllTyped {
  constructor(readonly message: string) {}
}

/**
 * The type of a place from its base and projections, or why there is none. A place that
 * ends at a unit instance has the type `unitdata`; a bare capability has no type. The
 * operands inside the place have to be atoms.
 */
export function typePlace(env: PlaceEnv, base: PlaceBase, proj: readonly Projection[]): PlaceTypeResult {
  try {
    const target = proj.reduce((at, step) => stepInto(env, at, step), baseTarget(env, base));
    if (target.kind === "typed") return { ok: true, ty: target.ty };
    return { ok: false, message: "a place cannot end at a capability" };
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

/** The place with projections appended; the argument is not changed. The result starts at the object of the same note. */
export function project(env: PlaceEnv, place: Place, ...projections: readonly Projection[]): Place {
  const below = makePlace(env, place.base, [...place.proj, ...projections]);
  return place.of === undefined ? below : { ...below, of: place.of };
}

export function operandType(operand: Operand): TyId {
  return operand.kind === "const" ? operand.ty : operand.place.ty;
}

/**
 * A constant, or the value of a whole local: what may select an element or a unit
 * instance inside a place. Evaluating one reads no state and changes nothing, so a
 * `move` is not an atom.
 */
export function isAtom(operand: Operand): boolean {
  switch (operand.kind) {
    case "const":
      return true;
    case "read":
    case "copy":
      return operand.place.base.kind === "local" && operand.place.proj.length === 0;
    case "move":
    case "borrow":
    case "borrowMut":
      return false;
    default:
      return unreachable(operand, "operand");
  }
}

function baseTarget(env: PlaceEnv, base: PlaceBase): Target {
  const { tables, locals } = env;
  switch (base.kind) {
    case "local":
      return typed(locals.get(base.local).ty);
    case "cell": {
      const { ty, unit } = tables.cells.get(base.cell);
      checkInstance(env, base.instance, unit, "the cell's unit");
      return typed(ty);
    }
    case "cap":
      return { kind: "cap", cap: base.cap };
    case "static":
      return typed(tables.statics.get(base.static).ty);
    default:
      return unreachable(base, "place base");
  }
}

function stepInto(env: PlaceEnv, at: Target, step: Projection): Target {
  const { interner: t, tables } = env;
  switch (step.kind) {
    case "field":
      return typed(fieldType(env, at, step.name));
    case "tupleField":
      return typed(typeOf(env, at, "tuple", step.kind).elems[step.index] ?? fail(`a tuple has no element ${step.index}`));
    case "index": {
      const elem = at.kind === "typed" ? t.elementType(at.ty) : undefined;
      if (elem === undefined) return fail(`"index" does not apply to ${describe(env, at)}`);
      checkAtom(step.index, "an index");
      const index = t.get(operandType(step.index));
      return isInteger(index) ? typed(elem) : fail(`an index has an integer type, not "${index.kind}"`);
    }
    case "variant": {
      const { def } = typeOf(env, at, "union", step.kind);
      return typed(unionMember(t, tables.types, def, step.name) ?? fail(`the union ${unionName(tables, def)} has no variant "${step.name}"`));
    }
    case "variantField": {
      const sum = tables.types.sums.get(typeOf(env, at, "sum", step.kind).def);
      const variant = sum.variants.find((v) => v.name === step.variant) ?? fail(`the sum "${sum.name}" has no variant "${step.variant}"`);
      const field = variant.fields.find((f) => f.name === step.field);
      return typed((field ?? fail(`the variant "${sum.name}::${variant.name}" has no field "${step.field}"`)).ty);
    }
    case "some":
      return typed(typeOf(env, at, "option", step.kind).inner);
    case "inner":
      return typed(t.newtype(typeOf(env, at, "newtype", step.kind).def).base);
    case "unit": {
      const cap = at.kind === "cap" ? tables.caps.get(at.cap).kind : undefined;
      if (cap?.kind !== "unit") return fail(`"unit" does not apply to ${describe(env, at)}`);
      checkInstance(env, step.instance, cap.unit, "the capability's unit");
      return typed(t.unitdata(cap.unit));
    }
    case "cell": {
      const { unit } = typeOf(env, at, "unitdata", step.kind);
      const cell = tables.cells.get(step.cell);
      return cell.unit === unit ? typed(cell.ty) : fail(`the cell "${cell.name}" belongs to another unit`);
    }
    default:
      return unreachable(step, "projection");
  }
}

function fieldType(env: PlaceEnv, at: Target, name: string): TyId {
  const { shape } = typeOf(env, at, "object", "field");
  const struct = env.tables.types.structs.tryGet(shape) ?? fail(`the shape ${shape} has no struct`);
  return (struct.fields.find((f) => f.name === name) ?? fail(`the struct "${struct.name}" has no field "${name}"`)).ty;
}

function checkInstance({ interner }: PlaceEnv, instance: Operand, unit: UnitId, owner: string): void {
  checkAtom(instance, "a unit instance");
  if (operandType(instance) !== interner.unitref(unit)) fail(`the instance is not a reference of ${owner}`);
}

function checkAtom(operand: Operand, what: string): void {
  if (!isAtom(operand)) fail(`${what} inside a place is a constant or an unprojected local`);
}

function unionName(tables: PlaceTables, union: UnionId): string {
  const name = tables.types.unions.tryGet(union)?.name;
  return name === undefined ? String(union) : `"${name}"`;
}

/** The struct type of one member of a union, by the variant's name in the layout. */
export function unionMember(interner: TypeInterner, nominal: NominalTypes, union: UnionId, name: string): TyId | undefined {
  const index = nominal.unions.tryGet(union)?.variantNames.indexOf(name) ?? -1;
  const member = interner.unionDef(union).variants[index];
  return member && interner.object(member.shape);
}

/** The type at `at`, which has to be of the kind the projection `step` applies to. */
function typeOf<K extends TyKind>(env: PlaceEnv, at: Target, kind: K, step: string): TyOf<K> {
  const ty = at.kind === "typed" ? env.interner.get(at.ty) : undefined;
  return ty !== undefined && isKind(ty, kind) ? ty : fail(`"${step}" does not apply to ${describe(env, at)}`);
}

function typed(ty: TyId): Target {
  return { kind: "typed", ty };
}

function fail(message: string): never {
  throw new IllTyped(message);
}

function describe({ interner }: PlaceEnv, target: Target): string {
  switch (target.kind) {
    case "typed":
      return `a place of kind "${interner.get(target.ty).kind}"`;
    case "cap":
      return "a capability";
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
 * list is a prefix of the other. Two cells never overlap, nor do instances of two units;
 * two indices or two instances of one unit do unless both are distinct constants. Two fields of one sum variant do not
 * overlap; fields of two variants do, since the payloads occupy the same storage and
 * nothing here says which variant is live. The access mode of a cell base has no
 * influence: every mode names the same storage.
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
export function storagePath(place: Place): readonly Projection[] {
  const { base, proj } = place;
  if (base.kind !== "cell") return proj;
  return [{ kind: "unit", instance: base.instance }, { kind: "cell", cell: base.cell }, ...proj];
}

export function basesOverlap(a: PlaceBase, b: PlaceBase): boolean {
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

/** For two steps after the same steps. */
export function compareSteps(a: Projection, b: Projection): StepOrder {
  switch (a.kind) {
    case "field":
      return b.kind !== "field" ? "unrelated" : a.name === b.name ? "may-equal" : "disjoint";
    case "tupleField":
      return b.kind !== "tupleField" ? "unrelated" : a.index === b.index ? "may-equal" : "disjoint";
    case "index":
      return b.kind !== "index" ? "unrelated" : distinctConstants(a.index, b.index) ? "disjoint" : "may-equal";
    case "unit":
      if (b.kind !== "unit") return "unrelated";
      // Instances of two units have references of two types.
      return operandType(a.instance) !== operandType(b.instance) || distinctConstants(a.instance, b.instance) ? "disjoint" : "may-equal";
    case "cell":
      return b.kind !== "cell" ? "unrelated" : a.cell === b.cell ? "may-equal" : "disjoint";
    // The payloads of two variants occupy the same storage.
    case "variant":
      return b.kind === "variant" && a.name === b.name ? "may-equal" : "unrelated";
    case "variantField":
      if (b.kind !== "variantField" || a.variant !== b.variant) return "unrelated";
      return a.field === b.field ? "may-equal" : "disjoint";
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
