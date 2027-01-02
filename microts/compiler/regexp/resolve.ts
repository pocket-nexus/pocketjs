// Syntax tree -> Matcher: the flags i, m and s, the modifiers of groups, the properties and
// the classes become sets of characters.

import { unreachable } from "../support/assert.ts";
import { countsPoints } from "./flags.ts";
import { groupsIn, itemsOf, type Matcher, type ResolvedPattern } from "./matcher.ts";
import {
  type CharSet, complement, difference, DIGITS, EMPTY_SET, intersect, LINE_ENDS, MAX_POINT, MAX_UNIT, single, SPACES, union,
  WORD_CHARS,
} from "./sets.ts";
import type { ClassLetter, ClassSet, PatternSyntax, Syntax, TextRange } from "./syntax.ts";
import type { FoldMode, UnicodeTables } from "./unicode.ts";

export function resolvePattern(syntax: PatternSyntax, tables: UnicodeTables): ResolvedPattern {
  const { flags } = syntax;
  const points = countsPoints(flags);
  const { ignoreCase, multiline, dotAll } = flags;
  const scope: Scope = { ignoreCase, multiline, dotAll };
  const all = new Set(syntax.groups.map((group) => group.index));
  const root = new Resolver(syntax, tables, points, all).node(syntax.root, scope);
  // A part repeated zero times is gone from the matcher, and so are its groups.
  const present = new Set(groupsIn(root));
  if (present.size === all.size) return { syntax, root, points };
  return { syntax, root: new Resolver(syntax, tables, points, present).node(syntax.root, scope), points };
}

/** The flags that a group can change. */
interface Scope {
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
}

class Resolver {
  private readonly pattern: PatternSyntax;
  private readonly tables: UnicodeTables;
  private readonly mode: FoldMode;
  /** The groups that a match can set. */
  private readonly groups: ReadonlySet<number>;
  /** The last character. */
  private readonly top: number;

  constructor(pattern: PatternSyntax, tables: UnicodeTables, points: boolean, groups: ReadonlySet<number>) {
    this.pattern = pattern;
    this.groups = groups;
    this.tables = tables;
    this.mode = points ? "point" : "unit";
    this.top = points ? MAX_POINT : MAX_UNIT;
  }

  node(syntax: Syntax, scope: Scope): Matcher {
    const range = { start: syntax.start, end: syntax.end };
    const fold = scope.ignoreCase ? this.mode : undefined;
    switch (syntax.kind) {
      case "sequence": {
        const items = syntax.items.flatMap((item) => itemsOf(this.node(item, scope)));
        const [only] = items;
        return only !== undefined && items.length === 1 ? only : { kind: "sequence", items, ...range };
      }
      case "choice":
        return { kind: "choice", arms: syntax.arms.map((arm) => this.node(arm, scope)), ...range };
      case "group":
        return { kind: "group", index: syntax.index, body: this.node(syntax.body, scope), ...range };
      case "plainGroup":
        return this.node(syntax.body, { ...scope, ...syntax.modifiers });
      case "repeat": {
        const { min, max, lazy, groupsBefore, groupsAfter } = syntax;
        if (max === 0) return { kind: "sequence", items: [], ...range };
        const body = this.node(syntax.body, scope);
        if (min === 1 && max === 1) return body;
        return { kind: "repeat", body, min, max, lazy, groups: { before: groupsBefore, after: groupsAfter }, ...range };
      }
      case "look": {
        const { behind, negated, groupsBefore, groupsAfter } = syntax;
        return { kind: "look", behind, negated, body: this.node(syntax.body, scope), groups: { before: groupsBefore, after: groupsAfter }, ...range };
      }
      case "lineStart":
        return { kind: scope.multiline ? "lineStart" : "textStart", ...range };
      case "lineEnd":
        return { kind: scope.multiline ? "lineEnd" : "textEnd", ...range };
      case "wordBoundary":
        return { kind: "wordBoundary", negated: syntax.negated, word: this.wordChars(scope), ...range };
      case "char":
        return { kind: "set", set: this.fold(single(syntax.char), scope), ...range };
      case "dot":
        return { kind: "set", set: complement(scope.dotAll ? EMPTY_SET : LINE_ENDS, this.top), ...range };
      case "class":
        return { kind: "set", set: this.fold(this.classSet(syntax.set, scope), scope), ...range };
      case "reference":
        return this.reference([syntax.index], fold, range);
      case "namedReference": {
        const named = this.pattern.groups.filter((group) => group.name === syntax.name);
        return this.reference(named.map((group) => group.index), fold, range);
      }
      case "hole":
        return { kind: "hole", hole: syntax.hole, fold, ...range };
      default:
        return unreachable(syntax, "syntax node");
    }
  }

  /** A reference to groups that are never set matches the empty text. */
  private reference(indices: readonly number[], fold: FoldMode | undefined, range: TextRange): Matcher {
    const groups = indices.filter((index) => this.groups.has(index));
    return groups.length === 0 ? { kind: "sequence", items: [], ...range } : { kind: "reference", groups, fold, ...range };
  }

  /**
   * The members as the flags define them. A negated class is the complement of every character
   * equal to a member, so the case classes are added before the complement.
   */
  private classSet(set: ClassSet, scope: Scope): CharSet {
    switch (set.kind) {
      case "char":
        return single(set.char);
      case "chars":
        return union(...set.chars.map(single));
      case "range":
        return [set.first, set.last];
      case "letter":
        return this.letterSet(set.letter, set.negated, scope);
      case "property": {
        const members = this.tables.property(set.expression) ?? EMPTY_SET;
        if (!set.negated) return members;
        // With v the property is folded before its complement is taken, with u after it.
        return complement(this.pattern.flags.unicodeSets ? this.fold(members, scope) : members, this.top);
      }
      case "union":
        return this.negate(this.fold(union(...set.items.map((item) => this.classSet(item, scope))), scope), set.negated);
      case "intersection":
        return this.negate(this.operands(set.operands, scope).reduce(intersect), set.negated);
      case "difference":
        return this.negate(this.operands(set.operands, scope).reduce(difference), set.negated);
      default:
        return unreachable(set, "class");
    }
  }

  private operands(sets: readonly ClassSet[], scope: Scope): CharSet[] {
    return sets.map((set) => this.fold(this.classSet(set, scope), scope));
  }

  private negate(set: CharSet, negated: boolean): CharSet {
    return negated ? complement(set, this.top) : set;
  }

  private letterSet(letter: ClassLetter, negated: boolean, scope: Scope): CharSet {
    switch (letter) {
      case "d":
        return this.negate(DIGITS, negated);
      case "s":
        return this.negate(SPACES, negated);
      case "w":
        return this.negate(this.wordChars(scope), negated);
      default:
        return unreachable(letter, "class letter");
    }
  }

  /** With i and a code point mode, U+017F and U+212A are word characters. */
  private wordChars(scope: Scope): CharSet {
    return this.mode === "point" ? this.fold(WORD_CHARS, scope) : WORD_CHARS;
  }

  private fold(set: CharSet, scope: Scope): CharSet {
    return scope.ignoreCase ? this.tables.closeOverCase(set, this.mode) : set;
  }
}
