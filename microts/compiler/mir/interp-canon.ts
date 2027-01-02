// The canonical text of a value: the form in which the guest, the interpreter and the
// native program write what a conformance case observes. Its definition is the comment of
// testing/canon.ts. The functions here start from a typed value, so a literal of an enum
// and an integer of 64 bits need no JavaScript value of their own.

import { bug, unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { compareText, type LiteralValue } from "../types/keys.ts";
import { expectKind } from "../types/ty.ts";
import type { ValueTypes } from "./interp-types.ts";
import { describeValue, expectItems, expectNumeric, expectText, expectValue, isTagged, type Value } from "./interp-value.ts";

/** The text of an absent value. A property that has it is left out of its object. */
const ABSENT = "undefined";

export function canonText(value: Value, id: TyId, types: ValueTypes): string {
  const ty = types.get(id);
  switch (ty.kind) {
    case "unit":
      return ABSENT;
    case "null":
      return "null";
    case "bool":
      return String(value);
    case "int":
    case "usize":
    // An `f32` is held as the double of the same value, whose text is the canonical one.
    case "float":
      return String(expectNumeric(value));
    case "str":
      return JSON.stringify(expectText(value));
    case "enum":
      return literalText(types.literal(id, expectValue(value, "enum").variant));
    case "newtype":
      return canonText(expectValue(value, "newtype").value, types.interner.newtype(ty.def).base, types);
    case "option":
      return isTagged(value, "none") ? ty.absent : canonText(expectValue(value, "some").value, ty.inner, types);
    case "array":
    case "fixed":
      return list(expectItems(value).map((item) => canonText(item, ty.elem, types)));
    case "tuple":
      return list(expectItems(value).map((item, i) => canonText(item, ty.elems[i] ?? bug("a tuple with too many elements"), types)));
    case "cap":
      return canonText(value, ty.inner, types);
    case "object":
      return structText(value, id, types);
    case "union": {
      const { variant, member } = expectValue(value, "union");
      return structText(member, types.memberOf(id, variant), types);
    }
    case "error":
    case "never":
    case "fn":
    case "cell":
    case "view":
    case "noderef":
    case "task":
    case "param":
    case "sum":
    case "unitref":
    case "instance":
    case "unitdata":
      return bug(`${describeValue(value)} of the type kind "${ty.kind}" has no canonical text`);
    default:
      return unreachable(ty, "type");
  }
}

function list(items: readonly string[]): string {
  return `[${items.join(",")}]`;
}

function structText(value: Value, ty: TyId, types: ValueTypes): string {
  const { interner } = types;
  const { fields } = expectValue(value, "struct");
  const { shape } = expectKind(types.get(ty), "object");
  const parts = types
    .structFields(ty)
    .filter((field) => !interner.isPrivate(shape, field.name))
    .map((field) => ({ name: field.name, text: canonText(fields.get(field.name) ?? bug(`a struct without its field "${field.name}"`), field.ty, types) }))
    .filter(({ text }) => text !== ABSENT)
    .sort((a, b) => compareText(a.name, b.name))
    .map(({ name, text }) => `${isIdentifier(name) ? name : JSON.stringify(name)}:${text}`);
  return `${interner.className(shape) ?? ""}{${parts.join(",")}}`;
}

export function literalText(literal: LiteralValue): string {
  return typeof literal === "string" ? JSON.stringify(literal) : String(literal);
}

/** `[A-Za-z_$][A-Za-z0-9_$]*` */
export function isIdentifier(name: string): boolean {
  return name !== "" && !isDigit(name.charCodeAt(0)) && [...name].every((char) => isIdentifierUnit(char.charCodeAt(0)));
}

export function isIdentifierUnit(unit: number): boolean {
  const letter = unit | 0x20;
  return (letter >= 0x61 && letter <= 0x7a) || isDigit(unit) || unit === 0x5f || unit === 0x24;
}

function isDigit(unit: number): boolean {
  return unit >= 0x30 && unit <= 0x39;
}
