// The absent values a type admits: `undefined`, `null` or both. An option stores one of them,
// so a type with both is an option in an option. The questions here are about the set of
// values and do not depend on that nesting.

import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "./interner.ts";
import type { Absence } from "./ty.ts";

/** In the order of the nesting, outermost first. */
export const ABSENCES = ["undefined", "null"] as const satisfies readonly Absence[];

/** The absent values of the type, outermost first. */
export function absencesOf(types: TypeInterner, id: TyId): readonly Absence[] {
  const ty = types.get(id);
  if (ty.kind === "unit") return ["undefined"];
  if (ty.kind === "null") return ["null"];
  return ty.kind === "option" ? [ty.absent, ...absencesOf(types, ty.inner)] : [];
}

/** Whether the value is one of the type. A type parameter admits what its argument admits, which is not known here. */
export function admits(types: TypeInterner, id: TyId, absent: Absence): boolean {
  return absencesOf(types, id).includes(absent);
}

/** The type without its absent values; `never` for a type that has no other value. */
export function presentPart(types: TypeInterner, id: TyId): TyId {
  const ty = types.get(id);
  if (ty.kind === "unit" || ty.kind === "null") return types.never;
  return ty.kind === "option" ? presentPart(types, ty.inner) : id;
}

/** The type with the absent values added. */
export function withAbsences(types: TypeInterner, id: TyId, absences: readonly Absence[]): TyId {
  return absences.reduce((ty, absent) => types.option(ty, absent), id);
}

/** The type without one of its absent values. */
export function withoutAbsence(types: TypeInterner, id: TyId, absent: Absence): TyId {
  return withAbsences(types, presentPart(types, id), absencesOf(types, id).filter((other) => other !== absent));
}
