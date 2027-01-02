// The flags of a pattern.

export interface PatternFlags {
  /** d: a match carries the positions of its groups. */
  readonly indices: boolean;
  /** g */
  readonly global: boolean;
  /** i */
  readonly ignoreCase: boolean;
  /** m: `^` and `$` also match at line ends. */
  readonly multiline: boolean;
  /** s: `.` also matches line ends. */
  readonly dotAll: boolean;
  /** u */
  readonly unicode: boolean;
  /** v */
  readonly unicodeSets: boolean;
  /** y */
  readonly sticky: boolean;
}

const LETTERS = {
  d: "indices",
  g: "global",
  i: "ignoreCase",
  m: "multiline",
  s: "dotAll",
  u: "unicode",
  v: "unicodeSets",
  y: "sticky",
} as const satisfies Readonly<Record<string, keyof PatternFlags>>;

type FlagLetter = keyof typeof LETTERS;

export const NO_FLAGS: PatternFlags = {
  indices: false,
  global: false,
  ignoreCase: false,
  multiline: false,
  dotAll: false,
  unicode: false,
  unicodeSets: false,
  sticky: false,
};

function isFlagLetter(letter: string): letter is FlagLetter {
  return Object.hasOwn(LETTERS, letter);
}

export type FlagsResult =
  | { readonly kind: "flags"; readonly flags: PatternFlags }
  /** `at` is the offset of the offending letter in the flags text. */
  | { readonly kind: "invalid"; readonly message: string; readonly at: number };

export function parseFlags(text: string): FlagsResult {
  const seen = new Set<FlagLetter>();
  const flags = { ...NO_FLAGS };
  for (let at = 0; at < text.length; at++) {
    const letter = text.charAt(at);
    if (!isFlagLetter(letter)) return { kind: "invalid", at, message: `\`${letter}\` is not a flag; the flags are d, g, i, m, s, u, v and y` };
    if (seen.has(letter)) return { kind: "invalid", at, message: `the flag ${letter} is written twice` };
    seen.add(letter);
    flags[LETTERS[letter]] = true;
    if (flags.unicode && flags.unicodeSets) return { kind: "invalid", at, message: "the flags u and v exclude each other; v includes u" };
  }
  return { kind: "flags", flags };
}

/** The value of the property `flags`: the letters in the order of ECMA-262. */
export function flagsText(flags: PatternFlags): string {
  let text = "";
  for (const letter of Object.keys(LETTERS)) if (isFlagLetter(letter) && flags[LETTERS[letter]]) text += letter;
  return text;
}

/** Whether a character of the pattern is a code point, not a code unit. */
export function countsPoints(flags: PatternFlags): boolean {
  return flags.unicode || flags.unicodeSets;
}
