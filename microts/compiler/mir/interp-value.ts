// The values of the interpreter. Every value is immutable, so two places that hold one
// value never share state: a write builds a new value for the root of the place.
//
// A value does not carry its type. The type of every place and operand is known from the
// program, and the operations that depend on it receive it.
//
// `js` and `meant` exist in a run that checks identity alone (interp-identity.ts).

import { bug, unreachable } from "../support/assert.ts";
import type { UnitId } from "../support/ids.ts";
import type { JsArray, JsRecord, Meant } from "./interp-js.ts";

export type Value =
  /** A bool. */
  | boolean
  /** An integer of at most 32 bits, a `usize`, or a float. An `f32` is the double of the same value. */
  | number
  /** An integer of 64 bits. */
  | bigint
  /** UTF-16 code units without a lone surrogate: a string of the output language cannot hold one. */
  | string
  | UnitValue
  | EnumValue
  | SeqValue
  | StructValue
  | UnionValue
  | SumValue
  | NoneValue
  | SomeValue
  | NewtypeValue
  | UnitRefValue;

/** What a value has in a run that checks identity. */
interface Checked {
  readonly meant?: Meant;
}

export interface UnitValue extends Checked {
  readonly kind: "unit";
}
/** A variant of an enum type, by index. */
export interface EnumValue extends Checked {
  readonly kind: "enum";
  readonly variant: number;
}
/** An array, a fixed array, an array with a capacity or a tuple. */
export interface SeqValue extends Checked {
  readonly kind: "seq";
  readonly items: readonly Value[];
  readonly js?: JsArray;
}
export interface StructValue extends Checked {
  readonly kind: "struct";
  readonly fields: ReadonlyMap<string, Value>;
  readonly js?: JsRecord;
}
export interface UnionValue extends Checked {
  readonly kind: "union";
  readonly variant: string;
  /** The struct of the variant. */
  readonly member: Value;
}
export interface SumValue extends Checked {
  readonly kind: "sum";
  readonly variant: string;
  readonly fields: ReadonlyMap<string, Value>;
  readonly js?: JsRecord;
}
export interface NoneValue extends Checked {
  readonly kind: "none";
}
export interface SomeValue extends Checked {
  readonly kind: "some";
  readonly value: Value;
}
export interface NewtypeValue extends Checked {
  readonly kind: "newtype";
  readonly value: Value;
}
/** The reference of a unit instance: its slot in the storage of the unit. */
export interface UnitRefValue extends Checked {
  readonly kind: "unitref";
  readonly unit: UnitId;
  readonly slot: number;
}

export const UNIT: UnitValue = { kind: "unit" };
export const NONE: NoneValue = { kind: "none" };

export const seq = (items: readonly Value[]): SeqValue => ({ kind: "seq", items });
export const some = (value: Value): SomeValue => ({ kind: "some", value });
/** `undefined` as the absent value. */
export const optional = (value: Value | undefined): NoneValue | SomeValue => (value === undefined ? NONE : some(value));

type Tagged = Extract<Value, { readonly kind: string }>;
type TaggedOf<K extends Tagged["kind"]> = Extract<Tagged, { readonly kind: K }>;

/** Narrows a value whose form follows from the type of its place. */
export function expectValue<K extends Tagged["kind"]>(value: Value, kind: K): TaggedOf<K> {
  return isTagged(value, kind) ? value : bug(`expected a value of the kind "${kind}", found ${describeValue(value)}`);
}

export function isTagged<K extends Tagged["kind"]>(value: Value, kind: K): value is TaggedOf<K> {
  return typeof value === "object" && value.kind === kind;
}

export function expectBool(value: Value): boolean {
  return typeof value === "boolean" ? value : bug(`expected a bool, found ${describeValue(value)}`);
}

export function expectText(value: Value): string {
  return typeof value === "string" ? value : bug(`expected a string, found ${describeValue(value)}`);
}

export function expectItems(value: Value): readonly Value[] {
  return expectValue(value, "seq").items;
}

/** An integer or a float. */
export function expectNumeric(value: Value): number | bigint {
  return typeof value === "number" || typeof value === "bigint" ? value : bug(`expected a number, found ${describeValue(value)}`);
}

/** An integer of any width as a number: an index, a count, a position. Above 2^53 it is the nearest double, which is outside every sequence too. */
export function expectIndex(value: Value): number {
  return Number(expectNumeric(value));
}

export function describeValue(value: Value): string {
  return typeof value === "object" ? `a value of the kind "${value.kind}"` : `the ${typeof value} ${String(value)}`;
}

/**
 * Structural equality, the operation `val.equals`. NaN differs from NaN and -0 equals 0.
 * Both operands have one type. `visit` is called for each pair of parts that is compared.
 */
export function valuesEqual(a: Value, b: Value, visit: () => void = ignore): boolean {
  visit();
  if (typeof a !== "object") return typeof a === typeof b ? a === b : mismatch(a, b);
  switch (a.kind) {
    case "unit":
      return isTagged(b, "unit") || mismatch(a, b);
    case "none":
      return isTagged(b, "none") || (isTagged(b, "some") ? false : mismatch(a, b));
    case "some":
      return isTagged(b, "some") ? valuesEqual(a.value, b.value, visit) : isTagged(b, "none") ? false : mismatch(a, b);
    case "enum":
      return a.variant === expectValue(b, "enum").variant;
    case "seq": {
      const other = expectItems(b);
      // The lengths are equal where the elements are compared.
      return a.items.length === other.length && a.items.every((item, i) => valuesEqual(item, other[i] as Value, visit));
    }
    case "struct":
      return fieldsEqual(a.fields, expectValue(b, "struct").fields, visit);
    case "union": {
      const other = expectValue(b, "union");
      return a.variant === other.variant && valuesEqual(a.member, other.member, visit);
    }
    case "sum": {
      const other = expectValue(b, "sum");
      return a.variant === other.variant && fieldsEqual(a.fields, other.fields, visit);
    }
    case "newtype":
      return valuesEqual(a.value, expectValue(b, "newtype").value, visit);
    case "unitref": {
      const other = expectValue(b, "unitref");
      return a.unit === other.unit && a.slot === other.slot;
    }
    default:
      return unreachable(a, "value");
  }
}

/** The comparison of `Array.prototype.includes`: NaN is found, as an element or as the value of an option. */
export function sameValueZero(a: Value, b: Value, visit: () => void = ignore): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || (Number.isNaN(a) && Number.isNaN(b));
  if (isTagged(a, "some") && isTagged(b, "some")) return sameValueZero(a.value, b.value, visit);
  return valuesEqual(a, b, visit);
}

function ignore(): void {}

function fieldsEqual(a: ReadonlyMap<string, Value>, b: ReadonlyMap<string, Value>, visit: () => void): boolean {
  for (const [name, value] of a) {
    const other = b.get(name) ?? bug(`a comparison with a value that has no field "${name}"`);
    if (!valuesEqual(value, other, visit)) return false;
  }
  return true;
}

function mismatch(a: Value, b: Value): never {
  return bug(`a comparison of ${describeValue(a)} with ${describeValue(b)}`);
}
