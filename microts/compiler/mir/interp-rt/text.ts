// text.*: strings. A string value holds no lone surrogate. An operation that cuts a
// surrogate pair gives U+FFFD for each half, as the runtime crate does.

import { bug } from "../../support/assert.ts";
import { intSpec } from "../interp-num.ts";
import { MOST_UNITS } from "../interp-steps.ts";
import { trap } from "../interp-trap.ts";
import { expectIndex, expectNumeric, expectText, expectValue, optional, seq, UNIT, type Value } from "../interp-value.ts";
import { assertCapacity, assertFits } from "./capacity.ts";
import { displayText } from "./display.ts";
import { arg, argType, pure, type RtImpl, type RtUse, update } from "./op.ts";

const text = (args: readonly Value[], index: number): string => expectText(arg(args, index));
const int = (args: readonly Value[], index: number): number => expectIndex(arg(args, index));

/** Operations by the type of their result. */
const toText = (run: (args: readonly Value[], use: RtUse) => string): RtImpl => pure((args, use) => run(args, use).toWellFormed());
const toInt = (run: (args: readonly Value[]) => number): RtImpl => pure((args, use) => use.types.int(run(args), use.ty));
const toBool = (run: (args: readonly Value[]) => boolean): RtImpl => pure((args) => run(args));
const toTexts = (run: (args: readonly Value[]) => readonly string[]): RtImpl => pure((args) => seq(run(args).map((part) => part.toWellFormed())));

/** The displayed operands from `first` on, one after the other. */
export function formatted(args: readonly Value[], use: RtUse, first: number): string {
  return args.map((value, i) => displayText(value, argType(use, first + i), use.types)).join("");
}

/** A count of code units, limited to what a program can hold. */
function assertLength(units: number): void {
  if (units > MOST_UNITS) trap("runtime", `a string of ${units} code units does not fit in memory`);
}

function repeat(value: string, count: number): string {
  if (count < 0) return trap("runtime", "repeat() count must not be negative");
  assertLength(value.length * count);
  return value.repeat(count);
}

function fixed(value: number, digits: number): string {
  if (digits < 0 || digits > 100) return trap("runtime", "toFixed() digits must be between 0 and 100");
  return value.toFixed(digits);
}

function pad(args: readonly Value[], run: (value: string, length: number, filler: string) => string): string {
  const [value, length, filler] = [text(args, 0), int(args, 1), text(args, 2)];
  if (filler !== "") assertLength(length);
  return run(value, length, filler);
}

function isScalarValue(code: number): boolean {
  return code >= 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

const fromCodePoint = (code: number): string => (isScalarValue(code) ? String.fromCodePoint(code) : "\ufffd");

function radixText(value: number | bigint, radix: number): string {
  if (radix < 2 || radix > 36) return trap("runtime", "toString() radix must be between 2 and 36");
  return value.toString(radix);
}

function charCode(value: string, index: number): number {
  if (index < 0 || index >= value.length) return trap("index-out-of-range", `the index ${index} is outside the text`);
  return value.charCodeAt(index);
}

export const TEXT = {
  "text.format": toText((args, use) => formatted(args, use, 0)),
  "text.append": update((target, args, use) => {
    const value = expectText(target) + formatted(args, use, 1);
    assertCapacity(use, value);
    return { value, result: UNIT };
  }),
  "text.toFixed": toText((args) => fixed(Number(expectNumeric(arg(args, 0))), int(args, 1))),
  "text.fromIntRadix": toText((args, use) => {
    if (intSpec(use.types.get(argType(use, 0))) === undefined) bug("the digits of a value that is not an integer");
    return radixText(expectNumeric(arg(args, 0)), int(args, 1));
  }),
  "text.eq": toBool((args) => text(args, 0) === text(args, 1)),
  "text.compare": toInt((args) => (text(args, 0) < text(args, 1) ? -1 : text(args, 0) > text(args, 1) ? 1 : 0)),
  "text.codePointCount": toInt((args) => [...text(args, 0)].length),
  "text.length": toInt((args) => text(args, 0).length),
  "text.at": pure((args) => optional(text(args, 0).at(int(args, 1))?.toWellFormed())),
  "text.charAt": toText((args) => text(args, 0).charAt(int(args, 1))),
  "text.charCodeAt": toInt((args) => charCode(text(args, 0), int(args, 1))),
  "text.codePointAt": pure((args, use) => {
    const code = text(args, 0).codePointAt(int(args, 1));
    const ty = use.types.get(use.ty);
    return optional(code === undefined ? undefined : use.types.int(code, ty.kind === "option" ? ty.inner : bug("the result of codePointAt is an option")));
  }),
  "text.slice": toText((args) => text(args, 0).slice(int(args, 1), int(args, 2))),
  "text.substring": toText((args) => text(args, 0).substring(int(args, 1), int(args, 2))),
  "text.indexOf": toInt((args) => text(args, 0).indexOf(text(args, 1), int(args, 2))),
  "text.lastIndexOf": toInt((args) => text(args, 0).lastIndexOf(text(args, 1), int(args, 2))),
  "text.includes": toBool((args) => text(args, 0).includes(text(args, 1), int(args, 2))),
  "text.startsWith": toBool((args) => text(args, 0).startsWith(text(args, 1), int(args, 2))),
  "text.endsWith": toBool((args) => text(args, 0).endsWith(text(args, 1), int(args, 2))),
  "text.toUpperCase": toText((args) => text(args, 0).toUpperCase()),
  "text.toLowerCase": toText((args) => text(args, 0).toLowerCase()),
  "text.trim": toText((args) => text(args, 0).trim()),
  "text.trimStart": toText((args) => text(args, 0).trimStart()),
  "text.trimEnd": toText((args) => text(args, 0).trimEnd()),
  "text.padStart": toText((args) => pad(args, (value, length, filler) => value.padStart(length, filler))),
  "text.padEnd": toText((args) => pad(args, (value, length, filler) => value.padEnd(length, filler))),
  "text.repeat": toText((args) => repeat(text(args, 0), int(args, 1))),
  "text.split": toTexts((args) => text(args, 0).split(text(args, 1))),
  "text.replace": toText((args) => text(args, 0).replace(text(args, 1), text(args, 2))),
  "text.replaceAll": toText((args) => text(args, 0).replaceAll(text(args, 1), text(args, 2))),
  "text.codePoints": pure((args, use) => {
    const elem = use.types.elementOf(use.ty);
    // A character of a string iterator has a code point.
    return seq([...text(args, 0)].map((char) => use.types.int(char.codePointAt(0) ?? 0, elem)));
  }),
  "text.chars": toTexts((args) => [...text(args, 0)]),
  "text.fromCodePoint": toText((args) => fromCodePoint(int(args, 0))),
  "text.fromCharCode": toText((args) => fromCodePoint(Number(BigInt.asUintN(16, BigInt(int(args, 0)))))),
  "text.toCap": toText((args, use) => {
    assertFits(use, use.ty, text(args, 0));
    return text(args, 0);
  }),
  "text.enumName": toText((args, use) => String(use.types.literal(argType(use, 0), expectValue(arg(args, 0), "enum").variant))),
} as const;
