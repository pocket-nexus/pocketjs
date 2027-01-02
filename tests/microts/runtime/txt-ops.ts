// The operations on texts as this JavaScript engine computes them.

import * as std from "../../../framework/src/std-microts.ts";
import { unreachable } from "../../../microts/compiler/support/assert.ts";
import { numberFromText, parseInteger } from "./num-rows.ts";
import { absent, bool, list, number, optional, text } from "./txt-row.ts";
import type { Value } from "./txt-row.ts";

/** The operations by the number of their text operands. Numbers follow the texts. */
export const OPS = {
  none: ["fromCharCode", "fromCodePoint", "toFixed", "toRadix", "digits"],
  one: [
    "length", "at", "charAt", "charCodeAt", "codePointAt", "index", "slice", "substring", "toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd",
    "repeat", "chars", "codePoints", "codePointCount", "utf8", "parseInt", "parseFloat", "number", "grow",
  ],
  two: ["indexOf", "lastIndexOf", "includes", "startsWith", "endsWith", "order", "split", "padStart", "padEnd", "format", "append", "concat", "line"],
  three: ["replace", "replaceAll", "join"],
} as const;

export type Op = (typeof OPS)[keyof typeof OPS][number];

/** The radix of `parseInt(text)`. */
const absentRadix = (value: string): number => /^[+-]?0x/i.test(value.trimStart()) ? 16 : 10;

/** Operands that an operation does not have are the empty text and 0. */
export function run(op: Op, a: string, b: string, c: string, i: number, j: number): Value {
  switch (op) {
    case "length": return number(a.length);
    case "at": return optional(a.at(i), text);
    case "charAt": return text(a.charAt(i));
    case "charCodeAt": {
      const unit = a.charCodeAt(i);
      return Number.isNaN(unit) ? absent : number(unit);
    }
    case "codePointAt": return optional(a.codePointAt(i), number);
    case "index": return optional(a[i], text);
    case "slice": return text(a.slice(i, j));
    case "substring": return text(a.substring(i, j));
    case "toUpperCase": return text(a.toUpperCase());
    case "toLowerCase": return text(a.toLowerCase());
    case "trim": return text(a.trim());
    case "trimStart": return text(a.trimStart());
    case "trimEnd": return text(a.trimEnd());
    case "repeat": return text(a.repeat(i));
    case "chars": return list([...a].map(text));
    case "codePoints": return list(std.codePoints(a).map(number));
    case "codePointCount": return number(std.len(a));
    case "utf8": return text(a.toWellFormed());
    case "parseInt": return number(parseInteger(a, i === 0 ? absentRadix(a) : i));
    case "parseFloat": return number(parseFloat(a));
    case "number": return number(numberFromText(a));
    case "grow": {
      let out = "";
      for (let turn = 0; turn < i; turn++) out += `${turn}${a}`;
      return text(out);
    }
    case "indexOf": return number(a.indexOf(b, i));
    case "lastIndexOf": return number(a.lastIndexOf(b, i));
    case "includes": return bool(a.includes(b, i));
    case "startsWith": return bool(a.startsWith(b, i));
    case "endsWith": return bool(a.endsWith(b, i));
    case "order": return number(a < b ? -1 : a > b ? 1 : a === b ? 0 : NaN);
    case "split": return list(a.split(b).map(text));
    case "padStart": return text(a.padStart(i, b));
    case "padEnd": return text(a.padEnd(i, b));
    case "format": return text(`${a}${i}${b}`);
    case "append": {
      let out = a;
      out += `${b}${i}`;
      return text(out);
    }
    case "concat": return text(a + b);
    // The first two parts meet, so a pair that they cut is one character of the host.
    case "line": return text(`${a}${b}${i}${b}`.toWellFormed());
    case "replace": return text(a.replace(b, c));
    case "replaceAll": return text(a.replaceAll(b, c));
    case "join": return text([a, undefined, b, a].join(c));
    case "fromCharCode": return text(String.fromCharCode(i));
    case "fromCodePoint": return text(std.fromCodePoint(i));
    case "toFixed": return text(i.toFixed(j));
    case "toRadix": return text(i.toString(j));
    case "digits": return text(String(i));
    default: return unreachable(op);
  }
}
