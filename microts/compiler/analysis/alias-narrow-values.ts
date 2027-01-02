// Sets of values that tests tell apart. An element is a value of JavaScript: a literal, for
// a member of a union the value of its discriminant, `undefined` and `null`. Every other value of a
// place, such as an object or a number, is in a set when the set is the complement of a list.

import type { HirNarrowExpr } from "../hir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue } from "../types/keys.ts";

export type Atom = LiteralValue | undefined | null;

/** The listed values, or every value but the listed ones. */
export interface Values {
  readonly isComplement: boolean;
  readonly items: ReadonlySet<Atom>;
}

export const NONE: Values = { isComplement: false, items: new Set() };
export const ALL: Values = { isComplement: true, items: new Set() };
/** Every value but `undefined` and `null`. */
export const PRESENT: Values = complement(only([undefined, null]));

export function only(items: Iterable<Atom>): Values {
  return { isComplement: false, items: new Set(items) };
}

export function complement({ isComplement, items }: Values): Values {
  return { isComplement: !isComplement, items };
}

export function isNone({ isComplement, items }: Values): boolean {
  return !isComplement && items.size === 0;
}

export function includes({ isComplement, items }: Values, atom: Atom): boolean {
  return items.has(atom) !== isComplement;
}

export function meet(a: Values, b: Values): Values {
  if (a.isComplement && b.isComplement) return { isComplement: true, items: new Set([...a.items, ...b.items]) };
  const [listed, other] = a.isComplement ? [b, a] : [a, b];
  return only([...listed.items].filter((item) => includes(other, item)));
}

export function join(a: Values, b: Values): Values {
  return complement(meet(complement(a), complement(b)));
}

export function isWithin(a: Values, b: Values): boolean {
  return isNone(meet(a, complement(b)));
}

export function sameValues(a: Values, b: Values): boolean {
  return a === b || (a.isComplement === b.isComplement && a.items.size === b.items.size && [...a.items].every((item) => b.items.has(item)));
}

/** The absent value an option adds to its inner type; no value for another type. */
export function absentIn(types: TypeInterner, id: TyId): Values {
  const ty = types.get(id);
  return ty.kind === "option" ? only([ty.absent === "null" ? null : undefined]) : NONE;
}

/** The values a place of the type can hold. */
export function valuesOfType(types: TypeInterner, id: TyId): Values {
  const ty = types.get(id);
  switch (ty.kind) {
    case "option":
      return join(absentIn(types, id), valuesOfType(types, ty.inner));
    case "union":
      return only(types.unionDef(ty.def).variants.map(({ tag }) => tag));
    case "enum":
      return only(types.enumDef(ty.def).variants);
    case "bool":
      return only([false, true]);
    case "unit":
      return only([undefined]);
    case "null":
      return only([null]);
    case "never":
      return NONE;
    case "newtype":
      return valuesOfType(types, types.newtype(ty.def).base);
    case "cap":
      return valuesOfType(types, ty.inner);
    default:
      // Numbers, texts and objects: no test of one value leaves a smaller type of them.
      return PRESENT;
  }
}

/** The values the smaller type of a narrowing has. */
export function valuesLeft(types: TypeInterner, { how, value, ty }: HirNarrowExpr): Values {
  switch (how) {
    case "some":
      return complement(absentIn(types, value.ty));
    case "variant": {
      const from = types.get(value.ty);
      const to = types.get(ty);
      const member = from.kind === "union" && to.kind === "object" ? types.unionDef(from.def).variants.find(({ shape }) => shape === to.shape) : undefined;
      return only([(member ?? bug("a narrowing names no member of its union")).tag]);
    }
    case "subunion":
    case "subenum":
    case "int-to-enum":
    case "str-to-enum":
      return valuesOfType(types, ty);
    case "never":
      return NONE;
    case "map-array":
      // The elements are smaller; the array is the same value.
      return ALL;
    default:
      return unreachable(how, "narrowing");
  }
}
