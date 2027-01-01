// Reader of the differential fixtures of the runtime crate. The format is described in
// tests/microts/runtime/row.ts, which writes them.

import { readFileSync } from "node:fs";
import { bug, unreachable } from "../../../microts/compiler/support/assert.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { NONE, seq, some, type Value } from "../../../microts/compiler/mir/interp-value.ts";

export type RowValue =
  | { readonly kind: "int"; readonly value: bigint }
  | { readonly kind: "f64" | "f32"; readonly value: number }
  | { readonly kind: "str"; readonly value: string }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "absent" }
  | { readonly kind: "list"; readonly items: readonly RowValue[] };

export interface Row {
  readonly line: string;
  readonly op: string;
  readonly args: readonly RowValue[];
  readonly expected: RowValue;
}

const FIXTURES = new URL("../../../engine/microts-next/tests/fixtures/", import.meta.url);

export function readRows(file: string): readonly Row[] {
  const lines = readFileSync(new URL(file, FIXTURES), "utf8").split("\n");
  return lines.filter((line) => line !== "").map(parseRow);
}

function parseRow(line: string): Row {
  const [op = "", ...fields] = line.split("\t");
  const values = fields.map((field) => {
    const { value, end } = parseValue(field, 0);
    return end === field.length ? value : bug(`text after the value in ${line}`);
  });
  return { line, op, args: values.slice(0, -1), expected: values.at(-1) ?? bug(`a row without a result: ${line}`) };
}

function parseValue(text: string, start: number): { readonly value: RowValue; readonly end: number } {
  if (text[start] === "[") {
    const items: RowValue[] = [];
    let at = start + 1;
    while (text[at] !== "]") {
      const { value, end } = parseValue(text, at);
      items.push(value);
      at = text[end] === "|" ? end + 1 : end;
    }
    return { value: { kind: "list", items }, end: at + 1 };
  }
  let end = start;
  while (end < text.length && text[end] !== "|" && text[end] !== "]") end++;
  return { value: scalar(text.slice(start, start + 1), text.slice(start + 1, end)), end };
}

function scalar(tag: string, text: string): RowValue {
  switch (tag) {
    case "i":
      return { kind: "int", value: BigInt(text) };
    case "d":
      return { kind: "f64", value: Number(text) };
    case "f":
      return { kind: "f32", value: Number(text) };
    case "b":
      return { kind: "bool", value: text === "true" };
    case "s":
      return { kind: "str", value: text.replaceAll(/\\u\{([0-9a-f]+)\}/g, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16))) };
    case "u":
      return { kind: "absent" };
    default:
      return bug(`a value with the tag "${tag}"`);
  }
}

/**
 * The type that all samples have. An absent sample makes it an option. Without `int`, an
 * integer is an `i32`, or the type of 64 bits that holds it; an unknown part is an `i32`.
 */
export function typeOf(t: TypeInterner, samples: readonly RowValue[], int?: TyId): TyId {
  const present = samples.filter(({ kind }) => kind !== "absent");
  const inner = typeOfPresent(t, present, int);
  return present.length === samples.length ? inner : t.option(inner);
}

function typeOfPresent(t: TypeInterner, samples: readonly RowValue[], int: TyId | undefined): TyId {
  const [first] = samples;
  if (first === undefined) return int ?? t.i32;
  switch (first.kind) {
    case "int":
      return int ?? (BigInt.asIntN(32, first.value) === first.value ? t.i32 : first.value < 2n ** 63n ? t.i64 : t.u64);
    case "f64":
      return t.f64;
    case "f32":
      return t.f32;
    case "str":
      return t.str;
    case "bool":
      return t.bool;
    case "list":
      return t.array(typeOf(t, samples.flatMap((sample) => (sample.kind === "list" ? sample.items : bug("a list beside a scalar"))), int));
    case "absent":
      return bug("an absent value among the present ones");
    default:
      return unreachable(first);
  }
}

/** The row value as an interpreter value of the type. */
export function valueOf(t: TypeInterner, row: RowValue, id: TyId): Value {
  const ty = t.get(id);
  if (ty.kind === "option") return row.kind === "absent" ? NONE : some(valueOf(t, row, ty.inner));
  switch (row.kind) {
    case "int":
      return ty.kind === "int" && ty.bits === 64 ? row.value : Number(row.value);
    case "f64":
    case "f32":
    case "str":
    case "bool":
      return row.value;
    case "list": {
      const elem = t.elementType(id) ?? bug("a list for a type without elements");
      return seq(row.items.map((item) => valueOf(t, item, elem)));
    }
    case "absent":
      return { kind: "unit" };
    default:
      return unreachable(row);
  }
}

/** Equality of observations: NaN equals NaN, and -0 differs from 0. */
export function sameValue(a: Value, b: Value): boolean {
  return Bun.deepEquals(a, b, true) && !differentZeros(a, b);
}

function differentZeros(a: Value, b: Value): boolean {
  if (typeof a === "number" && typeof b === "number") return !Object.is(a, b);
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a.kind === "seq" && b.kind === "seq") return a.items.some((item, i) => differentZeros(item, b.items[i] ?? bug("arrays of different lengths")));
  return a.kind === "some" && b.kind === "some" && differentZeros(a.value, b.value);
}
