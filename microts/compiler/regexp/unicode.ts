// The Unicode data of patterns: property sets and case classes.
//
// The source is the regular expression engine that runs the compiler. Each set is read from it
// once, when a pattern first needs it. The guest build of a program runs on the same engine
// wherever the two builds are compared, so the tables have the Unicode version of the guest by
// construction; there is no copy in the repository that could fall behind. `version` names it.
//
// An object of this class is a cache without other state; a compiler session owns one.

import { type CharSet, EMPTY_SET, forEachRange, has, MAX_POINT, MAX_UNIT, single, union } from "./sets.ts";

/**
 * How the flag i compares two characters. `unit`: by `toUpperCase` of a code unit, the rule of
 * patterns without u and v. `point`: by simple case folding of a code point, the rule with them.
 */
export type FoldMode = "unit" | "point";

/** Characters that are equal under the flag i, ascending; at least two. */
export type CaseClass = readonly number[];

export class UnicodeTables {
  /** The Unicode version of the engine, or "unknown" where the engine does not say. */
  readonly version: string = engineUnicodeVersion();

  private readonly properties = new Map<string, CharSet | undefined>();
  private readonly stringProperties = new Map<string, boolean>();
  private readonly classes = new Map<FoldMode, readonly CaseClass[]>();
  private scalars: string | undefined;

  /**
   * The code points of `\p{expression}`, or undefined when the engine knows no such property of
   * code points. `expression` is the text between the braces.
   */
  property(expression: string): CharSet | undefined {
    if (!this.properties.has(expression)) this.properties.set(expression, this.readProperty(expression));
    return this.properties.get(expression);
  }

  /** Whether `\p{expression}` is a property of strings, which only the flag v allows. */
  isStringProperty(expression: string): boolean {
    let known = this.stringProperties.get(expression);
    if (known === undefined) {
      known = isPropertyText(expression) && compiles(`\\p{${expression}}`, "v") && !compiles(`\\p{${expression}}`, "u");
      this.stringProperties.set(expression, known);
    }
    return known;
  }

  isIdentifierStart(point: number): boolean {
    return has(this.property("ID_Start") ?? EMPTY_SET, point);
  }

  isIdentifierPart(point: number): boolean {
    return has(this.property("ID_Continue") ?? EMPTY_SET, point);
  }

  /** The classes of two or more characters that the flag i makes equal. */
  caseClasses(mode: FoldMode): readonly CaseClass[] {
    let classes = this.classes.get(mode);
    if (classes === undefined) this.classes.set(mode, (classes = this.readCaseClasses(mode)));
    return classes;
  }

  /** The set with every character that the flag i makes equal to a member. */
  closeOverCase(set: CharSet, mode: FoldMode): CharSet {
    const added: CharSet[] = [];
    for (const members of this.caseClasses(mode)) {
      if (!members.some((char) => has(set, char))) continue;
      for (const char of members) if (!has(set, char)) added.push(single(char));
    }
    return added.length === 0 ? set : union(set, ...added);
  }

  private readProperty(expression: string): CharSet | undefined {
    if (!isPropertyText(expression) || !compiles(`\\p{${expression}}`, "u")) return undefined;
    const runs = new RegExp(`\\p{${expression}}+`, "gu");
    const ranges: CharSet[] = [];
    this.scalars ??= allScalars();
    for (const match of this.scalars.matchAll(runs)) {
      const first = scalarAt(match.index);
      const end = match.index + match[0].length;
      // A run crosses the gap of the halves when it holds U+D7FF and U+E000.
      const last = scalarAt(end - 1);
      if (first < 0xd800 && last > 0xdfff) ranges.push([first, 0xd7ff], [0xe000, last]);
      else ranges.push([first, last]);
    }
    const one = new RegExp(`^\\p{${expression}}$`, "u");
    for (let half = 0xd800; half <= 0xdfff; half++) {
      if (one.test(String.fromCharCode(half))) ranges.push(single(half));
    }
    return union(...ranges);
  }

  /**
   * The candidates are the characters that a case function of the engine relates in some way;
   * its pattern matching decides for each pair. The two can disagree: an engine whose strings
   * know a newer Unicode version than its patterns upper-cases U+019B to U+A7DC, and its
   * `/\u019b/i` does not match U+A7DC.
   */
  private readCaseClasses(mode: FoldMode): readonly CaseClass[] {
    const candidates = new Map<string, Set<number>>();
    const relate = (key: string, char: number): void => {
      const members = candidates.get(key);
      if (members === undefined) candidates.set(key, new Set([char]));
      else members.add(char);
    };
    const cased = union(this.property("Changes_When_Casemapped") ?? EMPTY_SET, this.property("Changes_When_Casefolded") ?? EMPTY_SET);
    const top = mode === "unit" ? MAX_UNIT : MAX_POINT;
    forEachRange(cased, (first, last) => {
      for (let char = first; char <= Math.min(last, top); char++) {
        const text = String.fromCodePoint(char);
        for (const other of [text, text.toLowerCase(), text.toUpperCase()]) {
          const only = onlyPoint(other);
          for (const key of [other, other.toLowerCase().toUpperCase(), other.toUpperCase().toLowerCase()]) {
            relate(key, char);
            if (only !== undefined && only <= top) relate(key, only);
          }
        }
      }
    });
    const classes = new Map<number, Set<number>>();
    for (const members of candidates.values()) {
      for (const a of members.size < 2 ? [] : members) {
        const others = [...members].filter((b) => classes.get(a)?.has(b) !== true && a !== b);
        if (others.length === 0) continue;
        const same = mode === "unit" ? new RegExp(`^${unitEscape(a)}$`, "i") : new RegExp(`^\\u{${a.toString(16)}}$`, "iu");
        for (const b of others) if (same.test(String.fromCodePoint(b))) join(classes, a, b);
      }
    }
    return [...new Set(classes.values())].map((group) => [...group].sort((a, b) => a - b)).sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
  }
}

function unitEscape(unit: number): string {
  return `\\u${unit.toString(16).padStart(4, "0")}`;
}

/** The text of a property escape: a name, or a name and a value. */
function isPropertyText(expression: string): boolean {
  const parts = expression.split("=");
  return parts.length <= 2 && parts.every((part) => part !== "" && [...part].every(isPropertyChar));
}

function isPropertyChar(char: string): boolean {
  return (char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || (char >= "0" && char <= "9") || char === "_";
}

function compiles(text: string, flags: string): boolean {
  try {
    new RegExp(text, flags);
    return true;
  } catch {
    return false;
  }
}

/** Every code point except the halves of surrogate pairs, in order. */
function allScalars(): string {
  const parts: string[] = [];
  for (let start = 0; start <= MAX_POINT; start += 0x800) {
    if (start === 0xd800) continue;
    parts.push(String.fromCodePoint(...Array.from({ length: 0x800 }, (_, i) => start + i)));
  }
  return parts.join("");
}

/** The code point to which the unit at `index` of `allScalars()` belongs. */
function scalarAt(index: number): number {
  if (index < 0xd800) return index;
  if (index < 0xf800) return index + 0x800;
  return 0x10000 + ((index - 0xf800) >> 1);
}

function onlyPoint(text: string): number | undefined {
  const point = text.codePointAt(0);
  return point !== undefined && text.length === (point > MAX_UNIT ? 2 : 1) ? point : undefined;
}

/** Puts `a` and `b` into one class. */
function join(classes: Map<number, Set<number>>, a: number, b: number): void {
  const left = classes.get(a) ?? new Set([a]);
  const right = classes.get(b) ?? new Set([b]);
  if (left === right) return;
  for (const char of right) left.add(char);
  for (const char of left) classes.set(char, left);
}

function engineUnicodeVersion(): string {
  const versions: Readonly<Record<string, string | undefined>> | undefined =
    typeof process === "undefined" ? undefined : process.versions;
  return versions?.["unicode"] ?? "unknown";
}
