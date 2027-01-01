// Identity of types and definitions as sequences of numbers. Every table in types/ is
// keyed by such a sequence, so hashing and equality are derived from one encoding and
// cannot disagree. Text enters a sequence as the id a StringInterner gave it.

import { assert, unreachable } from "../support/assert.ts";
import type { ShapeId, SymId, TyId } from "../support/ids.ts";
import { hashInts, type KeyOps } from "../support/intern.ts";
import type { Span } from "../support/span.ts";
import type { Ty } from "./ty.ts";

export type Words = readonly number[];
export type SymOf = (text: string) => SymId;

export const wordOps: KeyOps<Words> = {
  hash: (key) => hashInts(key),
  equals: (a, b) => a.length === b.length && a.every((word, i) => word === b[i]),
};

/** Orders text by UTF-16 code unit: independent of the locale of the machine. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The kind comes first and fixes how the rest is read, so the encoding is injective. */
export function tyWords(ty: Ty, sym: SymOf): Words {
  const kind = sym(ty.kind);
  switch (ty.kind) {
    case "error":
    case "never":
    case "unit":
    case "bool":
    case "usize":
    case "str":
    case "view":
    case "noderef":
      return [kind];
    case "int":
      return [kind, ty.bits, Number(ty.signed)];
    case "float":
      return [kind, ty.bits];
    case "enum":
    case "newtype":
    case "union":
    case "param":
    case "sum":
      return [kind, ty.def];
    case "unitref":
      return [kind, ty.unit];
    case "object":
      return [kind, ty.shape];
    case "array":
      return [kind, ty.elem];
    case "fixed":
      return [kind, ty.elem, ty.len];
    case "tuple":
      return [kind, ...ty.elems];
    case "option":
      return [kind, ty.inner];
    case "cap":
      return [kind, ty.inner, ty.capacity];
    case "fn":
      return [kind, ty.ret, Number(ty.async), ...ty.params];
    case "cell":
      return [kind, ty.inner, sym(ty.access), sym(ty.flavor)];
    case "task":
      return [kind, ty.result];
    default:
      return unreachable(ty, "type");
  }
}

const STRUCTURAL = 0;
const NOMINAL = 1;

export interface FieldKey {
  readonly name: string;
  readonly ty: TyId;
  readonly optional: boolean;
  readonly readonly: boolean;
}

/** `fields` must be sorted by name. */
export function shapeWords(fields: readonly FieldKey[], sym: SymOf): Words {
  const words: number[] = [STRUCTURAL];
  for (const f of fields) words.push(sym(f.name), f.ty, Number(f.optional), Number(f.readonly));
  return words;
}

/**
 * What identifies a recursive object type: the place that declares it and the type
 * arguments it is used with.
 */
export interface ShapeDecl {
  readonly name: string;
  /** The declaration; for a merged interface its first one. */
  readonly span: Span;
  /** Includes the type parameters of enclosing functions that the declaration mentions. */
  readonly args: readonly TyId[];
}

export function nominalShapeWords({ name, span, args }: ShapeDecl, sym: SymOf): Words {
  return [NOMINAL, sym(name), span.file, span.start, span.end, ...args];
}

/** `variants` must be sorted. */
export function enumWords(variants: readonly (string | number)[], sym: SymOf): Words {
  return variants.flatMap((v) => (typeof v === "string" ? [0, sym(v)] : [1, v]));
}

/** `variants` must be sorted by tag. */
export function unionWords(
  discriminant: string,
  variants: readonly { readonly tag: string; readonly shape: ShapeId }[],
  sym: SymOf,
): Words {
  return [sym(discriminant), ...variants.flatMap((v) => [sym(v.tag), v.shape])];
}

export function newtypeWords(name: string, base: TyId, unit: string | undefined, sym: SymOf): Words {
  return unit === undefined ? [sym(name), base] : [sym(name), base, sym(unit)];
}

/** Sorted, without duplicates: numbers first by value, then strings by code unit. */
export function sortVariants(variants: readonly (string | number)[]): (string | number)[] {
  return [...new Set(variants)].sort((a, b) => {
    if (typeof a === "number") return typeof b === "number" ? a - b : -1;
    return typeof b === "number" ? 1 : compareText(a, b);
  });
}

export function assertCount(n: number, what: string): void {
  assert(Number.isSafeInteger(n) && n >= 0, `${what} must be a non-negative integer, found ${n}`);
}
