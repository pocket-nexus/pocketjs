// The syntax tree of a pattern: what is written, with every escape decoded to the character
// or class it names. Sets, case folding and the flags i, m and s are resolved in resolve.ts.

import type { PatternFlags } from "./flags.ts";

/** A half-open range of UTF-16 offsets in the pattern text. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** Run-time text inside a pattern: `at` is the offset in the text before which it stands. */
export interface PatternHole {
  readonly at: number;
}

/**
 * The text of a pattern. A hole stands for text that the program escapes at run time, so it
 * matches literally; several holes at one offset follow each other.
 */
export interface PatternText {
  readonly text: string;
  readonly holes: readonly PatternHole[];
}

export type Syntax =
  | (TextRange & { readonly kind: "sequence"; readonly items: readonly Syntax[] })
  | (TextRange & { readonly kind: "choice"; readonly arms: readonly Syntax[] })
  /** A capturing group; `index` counts from 1. */
  | (TextRange & { readonly kind: "group"; readonly index: number; readonly name?: string; readonly body: Syntax })
  /** `(?:…)` and `(?ims-ims:…)`. */
  | (TextRange & { readonly kind: "plainGroup"; readonly modifiers?: Modifiers; readonly body: Syntax })
  | (TextRange & {
      readonly kind: "repeat";
      readonly body: Syntax;
      readonly min: number;
      /** Infinity without an upper bound. */
      readonly max: number;
      readonly lazy: boolean;
      /** The groups inside the body: indices above `groupsBefore`, up to `groupsAfter`. */
      readonly groupsBefore: number;
      readonly groupsAfter: number;
    })
  | (TextRange & {
      readonly kind: "look";
      readonly behind: boolean;
      readonly negated: boolean;
      readonly body: Syntax;
      readonly groupsBefore: number;
      readonly groupsAfter: number;
    })
  | (TextRange & { readonly kind: "lineStart" })
  | (TextRange & { readonly kind: "lineEnd" })
  | (TextRange & { readonly kind: "wordBoundary"; readonly negated: boolean })
  | (TextRange & { readonly kind: "char"; readonly char: number })
  | (TextRange & { readonly kind: "dot" })
  | (TextRange & { readonly kind: "class"; readonly set: ClassSet })
  | (TextRange & { readonly kind: "reference"; readonly index: number })
  | (TextRange & { readonly kind: "namedReference"; readonly name: string })
  /** `hole` is the index in `PatternText.holes`. */
  | (TextRange & { readonly kind: "hole"; readonly hole: number });

export type SyntaxKind = Syntax["kind"];

/** `true` turns a flag on in the group, `false` turns it off. */
export interface Modifiers {
  readonly ignoreCase?: boolean;
  readonly multiline?: boolean;
  readonly dotAll?: boolean;
}

export type ClassLetter = "d" | "s" | "w";

/** A set of characters as written. */
export type ClassSet =
  | (TextRange & { readonly kind: "char"; readonly char: number })
  | (TextRange & { readonly kind: "range"; readonly first: number; readonly last: number })
  /** `\d`, `\s`, `\w`, and with `negated` their upper-case forms. */
  | (TextRange & { readonly kind: "letter"; readonly letter: ClassLetter; readonly negated: boolean })
  | (TextRange & { readonly kind: "property"; readonly expression: string; readonly negated: boolean })
  /** `[…]` */
  | (TextRange & { readonly kind: "union"; readonly negated: boolean; readonly items: readonly ClassSet[] })
  /** `[a&&b]` and `[a--b]` of the flag v; at least two operands. */
  | (TextRange & { readonly kind: "intersection"; readonly negated: boolean; readonly operands: readonly ClassSet[] })
  | (TextRange & { readonly kind: "difference"; readonly negated: boolean; readonly operands: readonly ClassSet[] })
  /** `\q{…}` of the flag v whose alternatives are single characters. */
  | (TextRange & { readonly kind: "chars"; readonly chars: readonly number[] });

export interface GroupName {
  readonly index: number;
  readonly name?: string;
}

export interface PatternSyntax {
  readonly source: PatternText;
  readonly flags: PatternFlags;
  readonly root: Syntax;
  /** The capturing groups in the order of their indices, from 1. */
  readonly groups: readonly GroupName[];
}
