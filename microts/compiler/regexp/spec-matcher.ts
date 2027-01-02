// A matcher that follows the pattern semantics of ECMA-262 step by step, over UTF-16 code
// units or code points. It is the second oracle of the tests, beside the guest: an engine has
// limits of its own after which it answers "no match". It is written for clarity, shares no
// code with the generated matchers, and nothing in the compiler calls it.

import { unreachable } from "../support/assert.ts";
import { countsPoints } from "./flags.ts";
import type { ClassSet, PatternSyntax, Syntax } from "./syntax.ts";
import type { FoldMode, UnicodeTables } from "./unicode.ts";

export type GroupPositions = readonly [start: number, end: number] | undefined;

export type SpecResult =
  /** The whole match and then the groups, in UTF-16 offsets. */
  | { readonly kind: "match"; readonly groups: readonly GroupPositions[] }
  | { readonly kind: "noMatch" }
  /** The search took more steps than the caller allows. */
  | { readonly kind: "limit" };

export interface SpecOptions {
  readonly from?: number;
  /** Match at `from` only. Default: the flag y. */
  readonly sticky?: boolean;
  /** The run-time texts of the holes. */
  readonly holes?: readonly string[];
  /** Default 200,000. */
  readonly maxSteps?: number;
}

/** `end` and the positions in `captures` are indices in the list of characters. */
interface State {
  readonly end: number;
  readonly captures: readonly GroupPositions[];
}
type Continuation = (state: State) => State | undefined;
type Step = (state: State, next: Continuation) => State | undefined;

interface Scope {
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
}

class StepLimit extends Error {}

export class SpecMatcher {
  private readonly pattern: PatternSyntax;
  private readonly tables: UnicodeTables;
  private readonly mode: FoldMode;
  private readonly equals = new Map<number, readonly number[]>();
  private readonly propertyTests = new Map<string, RegExp>();
  private chars: readonly number[] = [];
  private holes: readonly string[] = [];
  private steps = 0;

  constructor(pattern: PatternSyntax, tables: UnicodeTables) {
    this.pattern = pattern;
    this.tables = tables;
    this.mode = countsPoints(pattern.flags) ? "point" : "unit";
    for (const members of tables.caseClasses(this.mode)) for (const char of members) this.equals.set(char, members);
  }

  /** What `exec` finds from `from` on, without `lastIndex`. */
  match(text: string, options: SpecOptions = {}): SpecResult {
    const { from = 0, sticky = this.pattern.flags.sticky, holes = [], maxSteps = 200_000 } = options;
    // offsets[i] is the UTF-16 offset of character i, and the length of the text at the end.
    const offsets: number[] = [];
    const chars: number[] = [];
    for (let at = 0; at < text.length; ) {
      const char = (this.mode === "point" ? text.codePointAt(at) : text.charCodeAt(at)) ?? 0;
      offsets.push(at);
      chars.push(char);
      at += char > 0xffff ? 2 : 1;
    }
    offsets.push(text.length);
    this.chars = chars;
    this.holes = holes;
    this.steps = maxSteps;
    const { flags, root, groups } = this.pattern;
    const matcher = this.compile(root, flags, 1);
    // A start inside a pair of halves moves back to the character.
    let start = offsets.findLastIndex((offset) => offset <= from);
    try {
      for (; start <= chars.length; start++) {
        const found = matcher({ end: start, captures: groups.map(() => undefined) }, (state) => state);
        if (found !== undefined) {
          const all: GroupPositions[] = [[start, found.end], ...found.captures];
          return { kind: "match", groups: all.map((group) => group && [offsets[group[0]] ?? 0, offsets[group[1]] ?? 0]) };
        }
        if (sticky) break;
      }
      return { kind: "noMatch" };
    } catch (error) {
      // The continuations nest as deep as the match is long.
      if (error instanceof StepLimit || error instanceof RangeError) return { kind: "limit" };
      throw error;
    }
  }

  /** `direction` is 1 forward, and -1 inside a lookbehind. */
  private compile(node: Syntax, scope: Scope, direction: 1 | -1): Step {
    switch (node.kind) {
      case "sequence": {
        const items = node.items.map((item) => this.compile(item, scope, direction));
        if (direction === -1) items.reverse();
        return items.reduce<Step>((first, second) => (state, next) => first(state, (middle) => second(middle, next)), (state, next) => next(state));
      }
      case "choice": {
        const arms = node.arms.map((arm) => this.compile(arm, scope, direction));
        return (state, next) => {
          for (const arm of arms) {
            const found = arm(state, next);
            if (found !== undefined) return found;
          }
          return undefined;
        };
      }
      case "group": {
        const body = this.compile(node.body, scope, direction);
        return (state, next) =>
          body(state, (inner) => {
            const captures = [...inner.captures];
            captures[node.index - 1] = direction === 1 ? [state.end, inner.end] : [inner.end, state.end];
            return next({ end: inner.end, captures });
          });
      }
      case "plainGroup":
        return this.compile(node.body, { ...scope, ...node.modifiers }, direction);
      case "repeat": {
        const body = this.compile(node.body, scope, direction);
        return (state, next) => this.repeat(body, node, node.min, node.max, state, next);
      }
      case "look": {
        const body = this.compile(node.body, scope, node.behind ? -1 : 1);
        return (state, next) => {
          const found = body(state, (inner) => inner);
          if (node.negated) return found === undefined ? next(state) : undefined;
          return found === undefined ? undefined : next({ end: state.end, captures: found.captures });
        };
      }
      case "lineStart":
        return (state, next) => (state.end === 0 || (scope.multiline && isLineEnd(this.chars[state.end - 1])) ? next(state) : undefined);
      case "lineEnd":
        return (state, next) => (state.end === this.chars.length || (scope.multiline && isLineEnd(this.chars[state.end])) ? next(state) : undefined);
      case "wordBoundary":
        return (state, next) => {
          const before = this.isWord(this.chars[state.end - 1], scope);
          const after = this.isWord(this.chars[state.end], scope);
          return (before !== after) !== node.negated ? next(state) : undefined;
        };
      case "char":
        return this.one(direction, (char) => this.same(char, node.char, scope));
      case "dot":
        return this.one(direction, (char) => scope.dotAll || !isLineEnd(char));
      case "class":
        return this.one(direction, (char) => this.inClass(node.set, char, scope));
      case "reference":
        return this.reference([node.index], scope, direction);
      case "namedReference": {
        const named = this.pattern.groups.filter((group) => group.name === node.name);
        return this.reference(named.map((group) => group.index), scope, direction);
      }
      case "hole":
        return (state, next) => {
          const text = this.holes[node.hole] ?? "";
          const chars = this.mode === "point" ? [...text].map((char) => char.codePointAt(0) ?? 0) : Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
          return this.literal(chars, state, next, scope, direction);
        };
      default:
        return unreachable(node, "syntax node");
    }
  }

  private count(): void {
    if (this.steps-- <= 0) throw new StepLimit();
  }

  /** RepeatMatcher: an optional iteration that matches the empty text fails. */
  private repeat(body: Step, node: Syntax & { readonly kind: "repeat" }, min: number, max: number, state: State, next: Continuation): State | undefined {
    this.count();
    if (max === 0) return next(state);
    const afterIteration: Continuation = (inner) => {
      if (min === 0 && inner.end === state.end) return undefined;
      return this.repeat(body, node, Math.max(min - 1, 0), max - 1, inner, next);
    };
    const captures = [...state.captures];
    for (let index = node.groupsBefore + 1; index <= node.groupsAfter; index++) captures[index - 1] = undefined;
    const entered: State = { end: state.end, captures };
    if (min > 0) return body(entered, afterIteration);
    if (node.lazy) return next(state) ?? body(entered, afterIteration);
    return body(entered, afterIteration) ?? next(state);
  }

  private one(direction: 1 | -1, accepts: (char: number) => boolean): Step {
    return (state, next) => {
      this.count();
      const char = this.chars[direction === 1 ? state.end : state.end - 1];
      return char !== undefined && accepts(char) ? next({ end: state.end + direction, captures: state.captures }) : undefined;
    };
  }

  private reference(indices: readonly number[], scope: Scope, direction: 1 | -1): Step {
    return (state, next) => {
      const captured = indices.map((index) => state.captures[index - 1]).find((group) => group !== undefined);
      return captured === undefined ? next(state) : this.literal(this.chars.slice(...captured), state, next, scope, direction);
    };
  }

  private literal(expected: readonly number[], state: State, next: Continuation, scope: Scope, direction: 1 | -1): State | undefined {
    const end = state.end + direction * expected.length;
    const start = Math.min(end, state.end);
    if (start < 0 || start + expected.length > this.chars.length) return undefined;
    const equal = expected.every((char, i) => this.same(this.chars[start + i] ?? -1, char, scope));
    return equal ? next({ end, captures: state.captures }) : undefined;
  }

  // ---- characters -------------------------------------------------------------------

  /** The characters that the flag i makes equal to `char`. */
  private equalTo(char: number, scope: Scope): readonly number[] {
    return (scope.ignoreCase ? this.equals.get(char) : undefined) ?? [char];
  }

  private same(a: number, b: number, scope: Scope): boolean {
    return this.equalTo(a, scope).includes(b);
  }

  private isWord(char: number | undefined, scope: Scope): boolean {
    if (char === undefined) return false;
    return (this.mode === "point" ? this.equalTo(char, scope) : [char]).some(isWordChar);
  }

  private inClass(set: ClassSet, char: number, scope: Scope): boolean {
    if (set.kind === "union" && !this.pattern.flags.unicodeSets) {
      return this.equalTo(char, scope).some((equal) => set.items.some((item) => this.isMember(item, equal, scope))) !== set.negated;
    }
    return this.pattern.flags.unicodeSets ? this.isMember(set, char, scope) : this.equalTo(char, scope).some((equal) => this.isMember(set, equal, scope));
  }

  /** With v, membership is a property of the whole case class at every level; without, of the character. */
  private isMember(set: ClassSet, char: number, scope: Scope): boolean {
    const equals = this.pattern.flags.unicodeSets ? this.equalTo(char, scope) : [char];
    switch (set.kind) {
      case "char":
        return equals.includes(set.char);
      case "chars":
        return equals.some((equal) => set.chars.includes(equal));
      case "range":
        return equals.some((equal) => equal >= set.first && equal <= set.last);
      case "letter": {
        const member = set.letter === "d" ? char >= 0x30 && char <= 0x39 : set.letter === "s" ? isSpace(char) : this.isWord(char, scope);
        return member !== set.negated;
      }
      case "property": {
        let test = this.propertyTests.get(set.expression);
        if (test === undefined) this.propertyTests.set(set.expression, (test = new RegExp(`^\\p{${set.expression}}$`, "u")));
        const property = test;
        return equals.some((equal) => property.test(String.fromCodePoint(equal))) !== set.negated;
      }
      case "union":
        return set.items.some((item) => this.isMember(item, char, scope)) !== set.negated;
      case "intersection":
        return set.operands.every((operand) => this.isMember(operand, char, scope)) !== set.negated;
      case "difference": {
        const [first, ...others] = set.operands;
        const member = first !== undefined && this.isMember(first, char, scope) && !others.some((operand) => this.isMember(operand, char, scope));
        return member !== set.negated;
      }
      default:
        return unreachable(set, "class");
    }
  }
}

function isLineEnd(char: number | undefined): boolean {
  return char === 0x0a || char === 0x0d || char === 0x2028 || char === 0x2029;
}

function isWordChar(char: number): boolean {
  return (char >= 0x30 && char <= 0x39) || (char >= 0x41 && char <= 0x5a) || char === 0x5f || (char >= 0x61 && char <= 0x7a);
}

function isSpace(char: number): boolean {
  return char <= 0xffff && String.fromCharCode(char).trim() === "";
}
