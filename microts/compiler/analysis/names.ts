// Names for the nominal types and sums of the output. Every name is a function of the
// source: of the names it declares, or of the location a type was first seen at.

import { unreachable } from "../support/assert.ts";
import { compareText } from "../types/keys.ts";
import type { LiteralValue } from "../types/keys.ts";

/** Issues distinct names: a name that is taken gets the first free number from 2 on. */
export class UniqueNames {
  private readonly taken: Set<string>;

  constructor(reserved: Iterable<string> = []) {
    this.taken = new Set(reserved);
  }

  issue(wanted: string): string {
    let name = wanted;
    for (let n = 2; this.taken.has(name); n++) name = `${wanted}${n}`;
    this.taken.add(name);
    return name;
  }
}

/** The names of a list, made distinct in order. */
export function distinctNames(wanted: readonly string[]): readonly string[] {
  const names = new UniqueNames();
  return wanted.map((name) => names.issue(name));
}

/**
 * The words of a name or a text in Pascal case, as an identifier: `row item`, `row-item`
 * and `rowItem` give `RowItem`. `fallback` stands for a text without a letter or digit.
 */
export function pascalCase(text: string, fallback = "Value"): string {
  let out = "";
  let startsWord = true;
  for (const char of text) {
    if (!isWordChar(char)) {
      startsWord = true;
      continue;
    }
    out += startsWord ? char.toUpperCase() : char;
    startsWord = false;
  }
  if (out === "") return fallback;
  return isDigit(out.charAt(0)) ? `N${out}` : out;
}

/** The name of the enum or union variant that stands for a literal. */
export function literalName(value: LiteralValue): string {
  switch (typeof value) {
    case "string":
      return value === "" ? "empty" : value;
    case "number":
      return Object.is(value, -0) || value < 0 ? `neg${Math.abs(value)}` : `n${value}`;
    case "boolean":
      return String(value);
    default:
      return unreachable(value, "literal");
  }
}

function isDigit(char: string): boolean {
  return compareText(char, "0") >= 0 && compareText(char, "9") <= 0;
}

/** A letter has two cases or is above ASCII: a name in any script stays readable. */
function isWordChar(char: string): boolean {
  return isDigit(char) || char.toLowerCase() !== char.toUpperCase() || (char.codePointAt(0) ?? 0) > 0x7f;
}
