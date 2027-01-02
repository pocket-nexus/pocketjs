// The values of literal types, sets of them, and the property that tells the members of a union apart.
import ts from "typescript";
import type { TyId } from "../../support/ids.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { compareText, type LiteralValue } from "../../types/keys.ts";
import type { FieldForm, ObjectForm } from "./types-form.ts";
import type { SourceOrder } from "./types-order.ts";

/** The value of a literal type or of an enum member. Undefined for any other type. */
export function literalValueOf(type: ts.Type, checker: ts.TypeChecker): LiteralValue | undefined {
  if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
  // The public API has the two literal types and no value on them. A type in an
  // expression can be a second object for the same literal, so identity does not do.
  if ((type.flags & ts.TypeFlags.BooleanLiteral) !== 0) return checker.isTypeAssignableTo(type, checker.getTrueType());
  return undefined;
}

/**
 * Whether the type of a class field without an annotation is the one literal the checker
 * gives it. `readonly kind = "circle"` has the type `"circle"`, which tells the members of a
 * union apart. `readonly size = 3` is a number whose type its initialiser decides, and so is
 * any literal in a field that can be assigned.
 */
export function isLiteralField(declaration: ts.PropertyDeclaration, type: ts.Type): boolean {
  const isLiteral = type.isStringLiteral() || (type.flags & ts.TypeFlags.BooleanLiteral) !== 0;
  return isLiteral && (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly) !== 0;
}

/** The values of a closed set of literals; null for any other type. */
export function literalsOf(types: TypeInterner, id: TyId): readonly LiteralValue[] | null {
  const ty = types.get(id);
  if (ty.kind === "bool") return [false, true];
  return ty.kind === "enum" ? types.enumDef(ty.def).variants : null;
}

/** The type of the set: `bool` for both booleans. */
export function enumOf(types: TypeInterner, values: readonly LiteralValue[]): TyId {
  const all = [...new Set(values)];
  return all.length === 2 && all.includes(true) && all.includes(false) ? types.bool : types.enumOf(types.internEnum(all));
}

/**
 * `["a", "b"] as const`: elements that are all literals of one kind have the type of the
 * whole set, so that the list can be indexed by a variable and iterated. An element that is
 * read by a constant position is narrowed to its own literal by the checker.
 */
export function joinLiterals(types: TypeInterner, order: SourceOrder, elems: readonly TyId[]): readonly TyId[] {
  const sets = elems.map((elem) => literalsOf(types, elem));
  const values = sets.flatMap((set) => set ?? []);
  const [first] = values;
  if (first === undefined || sets.includes(null) || !values.every((value) => typeof value === typeof first)) return elems;
  const joined = enumOf(types, order.literals([...new Set(values)]));
  return elems.map(() => joined);
}

export interface Discriminant {
  readonly name: string;
  /** One per member, in the order of the members. */
  readonly tags: readonly Tag[];
}

export interface Tag {
  readonly value: LiteralValue;
  readonly field: FieldForm;
}

/** Whether the field is stored at a literal type that has the value. The checker gives a field whose initialiser is a number the type of that number. */
export type IsStored = (field: FieldForm, value: LiteralValue) => boolean;

/**
 * The property that has one literal type in every member, with distinct values. Of several,
 * the one that is declared first, over all members: the order of the members has no
 * influence, so `A | B` and `B | A` are one type. Without one, a property whose values
 * repeat; null when no property qualifies.
 */
export function discriminantOf(members: readonly ObjectForm[], checker: ts.TypeChecker, isStored: IsStored): Discriminant | null {
  const candidates = (members[0]?.fields ?? []).flatMap(({ name }) => candidate(name, members, checker, isStored));
  const [best] = candidates.sort(
    (a, b) => Number(b.distinct) - Number(a.distinct) || a.position - b.position || compareText(a.name, b.name),
  );
  return best ?? null;
}

interface Candidate extends Discriminant {
  readonly distinct: boolean;
  /** The sum of the positions in the members. */
  readonly position: number;
}

function candidate(name: string, members: readonly ObjectForm[], checker: ts.TypeChecker, isStored: IsStored): readonly Candidate[] {
  const tags: Tag[] = [];
  let position = 0;
  for (const { fields } of members) {
    const index = fields.findIndex((other) => other.name === name);
    const field = fields[index];
    const value = field === undefined || field.optional ? undefined : literalValueOf(field.type, checker);
    // The value of an enum member can be `0 / 0`; its type has been reported.
    if (field === undefined || value === undefined || !isStored(field, value) || (typeof value === "number" && !Number.isFinite(value))) return [];
    tags.push({ value, field });
    position += index;
  }
  return [{ name, tags, position, distinct: new Set(tags.map((tag) => tag.value)).size === tags.length }];
}
