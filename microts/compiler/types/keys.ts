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
    case "null":
    case "bool":
    case "usize":
    case "str":
    case "view":
    case "noderef":
    case "instance":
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
    case "unitdata":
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
      return [kind, ty.inner, Number(ty.absent === "null")];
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
 * What a declaration that identifies a shape declares. An instance of a class is a value of
 * that class and of no other: nothing but `new` makes one. A `type` is an interface or an
 * alias, whose values are records of its fields wherever they come from; it is identified by
 * its declaration only where it is recursive and has no structure to identify it by.
 */
export type ShapeDeclKind = "type" | "class" | "anonymous-class";

/** What identifies a nominal object type: the place that declares it and the type arguments it is used with. */
export interface ShapeDecl {
  readonly kind: ShapeDeclKind;
  /** For an anonymous class the name its type has in messages. */
  readonly name: string;
  /** The declaration; for a merged interface its first one. */
  readonly span: Span;
  /** Includes the type parameters of enclosing functions that the declaration mentions. */
  readonly args: readonly TyId[];
}

export function nominalShapeWords({ kind, name, span, args }: ShapeDecl, sym: SymOf): Words {
  return [NOMINAL, sym(kind), sym(name), span.file, span.start, span.end, ...args];
}

/** Whether two shapes are instances of one declaration, with any arguments. */
export function isSameDeclaration(a: ShapeDecl, b: ShapeDecl): boolean {
  return a.kind === b.kind && a.name === b.name && a.span.file === b.span.file && a.span.start === b.span.start && a.span.end === b.span.end;
}

/** The value of a literal type: a variant of an enum or the tag of a union member. */
export type LiteralValue = boolean | number | string;

/** Keeps `1`, `"1"`, `true` and `"true"` apart. Always two words. */
function literalWords(value: LiteralValue, sym: SymOf): Words {
  switch (typeof value) {
    case "string":
      return [0, sym(value)];
    case "number":
      return [1, value];
    case "boolean":
      return [2, Number(value)];
    default:
      return unreachable(value, "literal value");
  }
}

/** `variants` must be sorted. */
export function enumWords(variants: readonly LiteralValue[], sym: SymOf): Words {
  return variants.flatMap((v) => literalWords(v, sym));
}

/** `variants` must be sorted by tag. */
export function unionWords(
  discriminant: string,
  variants: readonly { readonly tag: LiteralValue; readonly shape: ShapeId }[],
  sym: SymOf,
): Words {
  return [sym(discriminant), ...variants.flatMap((v) => [...literalWords(v.tag, sym), v.shape])];
}

export function newtypeWords(name: string, base: TyId, unit: string | undefined, sym: SymOf): Words {
  return unit === undefined ? [sym(name), base] : [sym(name), base, sym(unit)];
}

/** Total: false, true, numbers ascending, strings by code unit. */
export function compareLiterals(a: LiteralValue, b: LiteralValue): number {
  if (typeof a === "string" && typeof b === "string") return compareText(a, b);
  if (typeof a === typeof b) return Number(a) - Number(b);
  return literalRank(a) - literalRank(b);
}

function literalRank(value: LiteralValue): number {
  return typeof value === "boolean" ? 0 : typeof value === "number" ? 1 : 2;
}

/** In the order of `compareLiterals`, without duplicates. */
export function sortLiterals(values: readonly LiteralValue[]): LiteralValue[] {
  return [...new Set(values)].sort(compareLiterals);
}

/** -0 and 0 are one literal type. */
export function normaliseLiteral(value: LiteralValue): LiteralValue {
  return value === 0 ? 0 : value;
}

export function assertCount(n: number, what: string): void {
  assert(Number.isSafeInteger(n) && n >= 0, `${what} must be a non-negative integer, found ${n}`);
}
