// The value of a property that several parts of a node can give: the props of a component,
// with its spreads, and the sources of `mergeProps`. The last part that gives a value wins.

import type { TyId } from "../support/ids.ts";
import type { FieldDef } from "../types/defs.ts";
import type { TypeQuery } from "./verify-types.ts";

/** A property one part has. */
export interface PropSource {
  readonly ty: TyId;
  /** The part may lack the property, and then gives nothing. */
  readonly optional: boolean;
}

/**
 * Which part is passed over in favour of an earlier one: in Vue one that lacks the
 * property, in Solid also one whose value is `undefined`.
 */
export type PassesOver = "missing" | "absent";

/** What is wrong with the value of a property, or null. `sources` are in the order of evaluation. */
export function propDefect(q: TypeQuery, field: Pick<FieldDef, "ty" | "optional">, sources: readonly PropSource[], passesOver: PassesOver): "type" | "absent" | null {
  const wanted = q.withoutOption(field.ty);
  const admitsAbsent = q.optionInner(field.ty) !== null;
  if (sources.length === 0) return field.optional ? null : "absent";
  for (const { ty, optional } of sources.toReversed()) {
    if (q.withoutOption(ty) !== wanted) return "type";
    const maybeAbsent = q.optionInner(ty) !== null;
    // This part gives the value and no earlier one is looked at.
    if (!optional && (!maybeAbsent || passesOver === "missing")) return maybeAbsent && !admitsAbsent && !field.optional ? "absent" : null;
  }
  return field.optional || admitsAbsent ? null : "absent";
}
