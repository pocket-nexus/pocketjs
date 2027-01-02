// The entry for a frontend: the pieces of a pattern's text and its flags go in, and either a
// pattern with its facts or the diagnostics come out.

import { flagsText, parseFlags } from "./flags.ts";
import { factsOf, halfClasses, type PatternFacts } from "./facts.ts";
import type { PatternIssue } from "./issues.ts";
import type { ResolvedPattern } from "./matcher.ts";
import { parsePattern } from "./parse.ts";
import { resolvePattern } from "./resolve.ts";
import type { PatternHole, PatternText } from "./syntax.ts";
import type { UnicodeTables } from "./unicode.ts";

/** A part of the text of a pattern, in order. A literal is one `text`. */
export type PatternPiece =
  | { readonly kind: "text"; readonly text: string }
  /** `RegExp.escape(x)`, or the function `escape` of the standard library. */
  | { readonly kind: "escaped" }
  /** Any other text that is known at run time only. */
  | { readonly kind: "computed" };

export interface AdmittedPattern {
  readonly kind: "pattern";
  readonly resolved: ResolvedPattern;
  readonly facts: PatternFacts;
  /** The properties `source` and `flags` of the value. Absent for a text with holes. */
  readonly source: string | undefined;
  readonly flags: string;
}

export type Admission = AdmittedPattern | { readonly kind: "refused"; readonly issues: readonly PatternIssue[] };

/** `flags` is undefined when they are known at run time only. Positions count in the text of all pieces. */
export function admitPattern(pieces: readonly PatternPiece[], flags: string | undefined, tables: UnicodeTables): Admission {
  const { text, holes, computed } = joinPieces(pieces);
  const issues: PatternIssue[] = computed.map((at) => computedIssue(at));
  if (flags === undefined) {
    issues.push({
      code: "MT2502",
      severity: "error",
      range: { start: 0, end: 0 },
      part: "flags",
      message: "the flags of this pattern are known at run time only, and the program contains no pattern compiler",
      help: "choose between literals: `ignoreCase ? /a/i : /a/`",
    });
  }
  const parsed = parseFlags(flags ?? "");
  if (parsed.kind === "invalid") {
    issues.push({ code: "MT2501", severity: "error", range: { start: parsed.at, end: parsed.at + 1 }, part: "flags", message: parsed.message });
  }
  if (issues.length > 0 || parsed.kind === "invalid") return { kind: "refused", issues };
  const result = parsePattern({ text, holes }, parsed.flags, tables);
  if (result.kind === "invalid") return { kind: "refused", issues: result.issues };
  const resolved = resolvePattern(result.syntax, tables);
  return { kind: "pattern", resolved, facts: factsOf(resolved), source: holes.length === 0 ? sourceText(text) : undefined, flags: flagsText(parsed.flags) };
}

function joinPieces(pieces: readonly PatternPiece[]): PatternText & { readonly computed: readonly number[] } {
  let text = "";
  const holes: PatternHole[] = [];
  const computed: number[] = [];
  for (const piece of pieces) {
    if (piece.kind === "text") text += piece.text;
    else if (piece.kind === "escaped") holes.push({ at: text.length });
    else computed.push(text.length);
  }
  return { text, holes, computed };
}

function computedIssue(at: number): PatternIssue {
  return {
    code: "MT2502",
    severity: "error",
    range: { start: at, end: at },
    message: "this pattern is built at run time, and the program contains no pattern compiler",
    help: "use a literal, or escape the text to find: `new RegExp(`^${RegExp.escape(name)}:`)`",
  };
}

/** The property `source`: the text in the form that a literal needs. */
export function sourceText(text: string): string {
  if (text === "") return "(?:)";
  let source = "";
  let inClass = false;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    const lineEnd = LINE_END_ESCAPES.get(char);
    if (char === "\\") {
      // The character after a backslash is escaped already; a line end loses the backslash.
      const next = text.charAt(++i);
      source += LINE_END_ESCAPES.get(next) ?? char + next;
    } else if (lineEnd !== undefined) {
      source += lineEnd;
    } else {
      if (char === "[") inClass = true;
      else if (char === "]") inClass = false;
      source += char === "/" && !inClass ? "\\/" : char;
    }
  }
  return source;
}

const LINE_END_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\u2028", "\\u2028"],
  ["\u2029", "\\u2029"],
]);

// ---- halves of surrogate pairs ------------------------------------------------------

/**
 * Reports the classes that answer differently for half of a character and for U+FFFD, which
 * stands for it in native text. `oneUnit`: the subject is a text of one code unit, such as
 * `s[i]`, so the class sees exactly the halves. Other texts hold a half only when they were cut
 * through a character.
 */
export function halfIssues(pattern: ResolvedPattern, subject: "oneUnit" | "text"): readonly PatternIssue[] {
  return halfClasses(pattern).map(({ start, end }): PatternIssue => {
    const range = { start, end };
    if (subject === "oneUnit") {
      return {
        code: "MT2506",
        severity: "error",
        range,
        message: "half of a character is U+FFFD in native text, and this class tells the two apart",
        help: "compare the code unit: `const unit = s.charCodeAt(i); unit >= 0xd800 && unit <= 0xdbff`",
      };
    }
    return {
      code: "MT2506",
      severity: "warning",
      range,
      message: "this class tells half of a character from U+FFFD; in a text that was cut through a character, native code sees U+FFFD",
      help: pattern.points ? "name the characters, or leave out the range from U+D800 to U+DFFF" : "add the flag u and name whole characters, such as `[\\u{1f600}-\\u{1f64f}]`",
    };
  });
}

/** A piece of a match that the program reads: the whole text (0), a group, or the texts between matches. */
export type MatchPiece = number | "between";

/** Warns about a piece that can start or end between the halves of a character. */
export function cutIssue(facts: PatternFacts, piece: MatchPiece): PatternIssue | undefined {
  const cuts = typeof piece === "number" && piece > 0 ? facts.groups[piece - 1]?.cutsPairs === true : facts.cutsPairs;
  if (!cuts) return undefined;
  const what = piece === 0 ? "the matched text" : piece === "between" ? "a text between two matches" : `group ${piece}`;
  return {
    code: "MT2509",
    severity: "warning",
    range: { start: 0, end: 0 },
    part: "flags",
    message: `${what} can be half of a character, which native text cannot hold`,
    help: "add the flag u",
  };
}
