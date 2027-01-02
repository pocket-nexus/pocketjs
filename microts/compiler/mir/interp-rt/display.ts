// The text of a value in a template literal: `String(value)`, by the type of the value.

import { bug, unreachable } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { ValueTypes } from "../interp-types.ts";
import { expectItems, expectNumeric, expectText, expectValue, isTagged, type Value } from "../interp-value.ts";

export function displayText(value: Value, id: TyId, types: ValueTypes): string {
  const ty = types.get(id);
  switch (ty.kind) {
    case "unit":
      return "undefined";
    case "null":
      return "null";
    case "bool":
      return String(value);
    case "int":
    case "usize":
      return String(expectNumeric(value));
    case "float": {
      const number = Number(expectNumeric(value));
      return ty.bits === 32 ? singleText(number) : String(number);
    }
    case "str":
      return expectText(value);
    case "enum":
      return String(types.literal(id, expectValue(value, "enum").variant));
    case "newtype":
      return displayText(expectValue(value, "newtype").value, types.interner.newtype(ty.def).base, types);
    case "cap":
      return displayText(value, ty.inner, types);
    case "option":
      return isTagged(value, "none") ? ty.absent : displayText(expectValue(value, "some").value, ty.inner, types);
    case "array":
    case "fixed":
      return joinText(value, () => ty.elem, ",", types);
    case "tuple":
      return joinText(value, (i) => ty.elems[i] ?? bug("a tuple with too many elements"), ",", types);
    case "error":
    case "never":
    case "object":
    case "union":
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
      return bug(`a value of the type kind "${ty.kind}" has no text`);
    default:
      return unreachable(ty, "type");
  }
}

/** `undefined` or `null`, which a type with both holds in an option of an option. */
function isAbsent(value: Value): boolean {
  return isTagged(value, "none") || isTagged(value, "unit") || (isTagged(value, "some") && isAbsent(value.value));
}

/** `Array.prototype.join`: an absent element is empty. */
export function joinText(list: Value, elem: (index: number) => TyId, separator: string, types: ValueTypes): string {
  return expectItems(list)
    .map((item, i) => (isAbsent(item) ? "" : displayText(item, elem(i), types)))
    .join(separator);
}

/** Every `f32` is an integer times 2^-149, and every text of up to nine digits an integer times 10^-60. */
const BINARY = 149;
const DECIMAL = 60;
const DIGITS = 9;

/**
 * The shortest decimal text that reads back as the same `f32`. Of several texts of that
 * length it is the one closest to the value, and of two equally close ones the one whose
 * last digit is even.
 */
export function singleText(value: number): string {
  if (!Number.isFinite(value) || value === 0) return String(value);
  const exact = BigInt(value * 2 ** BINARY) * 10n ** BigInt(DECIMAL);
  for (let digits = 1; digits <= DIGITS; digits++) {
    const text = value.toExponential(digits - 1);
    const mark = text.indexOf("e");
    const power = Number(text.slice(mark + 1)) - digits + 1;
    const nearest = BigInt(text.slice(0, mark).replace(".", ""));
    let best: { readonly number: number; readonly distance: bigint } | null = null;
    // The even candidate comes first where two are equally close.
    const around = nearest % 2n === 0n ? [nearest, nearest - 1n, nearest + 1n] : [nearest - 1n, nearest + 1n, nearest];
    for (const integer of around) {
      const number = Number(`${integer}e${power}`);
      if (Math.fround(number) !== value) continue;
      const difference = integer * 10n ** BigInt(power + DECIMAL) * 2n ** BigInt(BINARY) - exact;
      const distance = difference < 0n ? -difference : difference;
      if (best === null || distance < best.distance) best = { number, distance };
    }
    // Number::toString of a double gives back a text of up to 15 digits.
    if (best !== null) return String(best.number);
  }
  return bug(`no text of ${DIGITS} digits reads back as the f32 ${value}`);
}
