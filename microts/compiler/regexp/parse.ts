// The parser of patterns: the grammar of ECMA-262 with its additions for patterns without the
// flags u and v (octal escapes, lone braces and brackets, repeated lookahead).

import { Cursor, isDigit, isOneOf, joinHalves, PatternError } from "./cursor.ts";
import { countsPoints, type PatternFlags } from "./flags.ts";
import type { PatternIssue } from "./issues.ts";
import { checkStringProperty, type ClassContext, parseClass } from "./parse-class.ts";
import { parseCharEscape, parseClassEscape, takeUnicodeEscape } from "./parse-escape.ts";
import type { GroupName, Modifiers, PatternSyntax, PatternText, Syntax, TextRange } from "./syntax.ts";
import type { UnicodeTables } from "./unicode.ts";

/** The largest count of a repetition; the next value stands for "no bound" in a table. */
export const MAX_COUNT = 65_534;
/** One level of nesting is one level of recursion in the compiler. */
const MAX_DEPTH = 200;

export type ParseResult =
  | { readonly kind: "pattern"; readonly syntax: PatternSyntax }
  | { readonly kind: "invalid"; readonly issues: readonly PatternIssue[] };

/**
 * Parses a pattern. An invalid one has one issue for its first syntax error, which the guest
 * refuses as well, or one issue for each valid part that native code does not support.
 */
export function parsePattern(source: PatternText, flags: PatternFlags, tables: UnicodeTables): ParseResult {
  try {
    const parser = new Parser(source, flags, tables);
    const syntax = parser.parse();
    if (source.holes.length > 0) checkHoles(source, flags, tables);
    return parser.unsupported.length > 0 ? { kind: "invalid", issues: parser.unsupported } : { kind: "pattern", syntax };
  } catch (error) {
    if (error instanceof PatternError) return { kind: "invalid", issues: [error.issue] };
    throw error;
  }
}

/** A pattern whose text is a constant. */
export function constantText(text: string): PatternText {
  return { text, holes: [] };
}

/**
 * The text of a hole can be empty, and then its neighbours meet. Each hole must stand between
 * two terms of the pattern without it, so that the other terms do not depend on the text.
 */
function checkHoles(source: PatternText, flags: PatternFlags, tables: UnicodeTables): void {
  const parser = new Parser(constantText(source.text), flags, tables);
  let boundaries: ReadonlySet<number> | undefined;
  try {
    parser.parse();
    boundaries = parser.boundaries;
  } catch (error) {
    if (!(error instanceof PatternError)) throw error;
  }
  for (const { at } of source.holes) {
    if (boundaries?.has(at) === true) continue;
    const range = { start: Math.max(at - 1, 0), end: Math.min(at + 1, source.text.length) };
    throw new PatternError({
      code: "MT2505",
      severity: "error",
      range,
      message: "when this run-time text is empty, the characters around it form another pattern",
      help: "separate them with a group: `(?:…)`",
    });
  }
}

/** The names that take part in one way through a term; a name can stand in several arms of a choice. */
type Names = ReadonlyMap<string, TextRange>;
const NO_NAMES: Names = new Map();

interface Term {
  readonly node: Syntax;
  readonly names: Names;
  readonly repeatable: boolean;
}

class Parser {
  readonly unsupported: PatternIssue[] = [];
  /** Offsets at which a term starts or ends. */
  readonly boundaries = new Set<number>([0]);
  private readonly source: PatternText;
  private readonly flags: PatternFlags;
  private readonly cursor: Cursor;
  private readonly context: ClassContext;
  private readonly groups: GroupName[] = [];
  private readonly groupTotal: number;
  private readonly namedReferences: (TextRange & { readonly name: string })[] = [];

  constructor(source: PatternText, flags: PatternFlags, tables: UnicodeTables) {
    this.source = source;
    this.flags = flags;
    this.cursor = new Cursor(source, countsPoints(flags));
    const { total, hasNames } = countGroups(source.text, flags.unicodeSets);
    this.groupTotal = total;
    this.context = { cursor: this.cursor, tables, unicodeSets: flags.unicodeSets, hasNames, unsupported: this.unsupported };
  }

  parse(): PatternSyntax {
    const { node } = this.parseChoice(0);
    if (this.cursor.isNext(")")) this.cursor.fail("this parenthesis closes no group");
    for (const reference of this.namedReferences) {
      if (!this.groups.some((group) => group.name === reference.name)) {
        this.cursor.position = reference.end;
        this.cursor.fail(`the pattern has no group named \`${reference.name}\``, reference.start);
      }
    }
    return { source: this.source, flags: this.flags, root: node, groups: this.groups };
  }

  private parseChoice(depth: number): { readonly node: Syntax; readonly names: Names } {
    const cursor: Cursor = this.cursor;
    const start = cursor.position;
    if (depth > MAX_DEPTH) {
      this.cursor.position = cursor.text.length;
      throw new PatternError({ code: "MT2503", severity: "error", range: { start, end: start + 1 }, message: `groups nested deeper than ${MAX_DEPTH} levels are not supported` });
    }
    const arms: Syntax[] = [];
    const names = new Map<string, TextRange>();
    do {
      const arm = this.parseSequence(depth);
      arms.push(arm.node);
      for (const [name, range] of arm.names) names.set(name, range);
    } while (cursor.take("|"));
    const [only] = arms;
    if (only !== undefined && arms.length === 1) return { node: only, names };
    return { node: { kind: "choice", arms, ...cursor.rangeFrom(start) }, names };
  }

  private parseSequence(depth: number): { readonly node: Syntax; readonly names: Names } {
    const cursor: Cursor = this.cursor;
    const start = cursor.position;
    const items: Syntax[] = [];
    const names = new Map<string, TextRange>();
    this.boundaries.add(start);
    while (cursor.peek() !== -1 && !cursor.isNext("|") && !cursor.isNext(")")) {
      const before = this.groups.length;
      const termStart = cursor.position;
      const term = this.parseTerm(depth);
      for (const [name, range] of term.names) {
        if (names.has(name)) {
          cursor.position = range.end;
          cursor.fail(`two groups named \`${name}\` can take part in one match`, range.start, "groups can share a name when they stand in different alternatives");
        }
        names.set(name, range);
      }
      items.push(this.parseQuantifier(term, termStart, before));
      this.boundaries.add(cursor.position);
    }
    const [only] = items;
    if (only !== undefined && items.length === 1) return { node: only, names };
    return { node: { kind: "sequence", items, ...cursor.rangeFrom(start) }, names };
  }

  private parseTerm(depth: number): Term {
    const cursor: Cursor = this.cursor;
    const start = cursor.position;
    const hole = cursor.takeHole();
    if (hole !== undefined) {
      if (this.isQuantifierNext()) cursor.fail("a repetition after run-time text repeats its last character only", start, "repeat the whole text with `(?:…)`");
      return fixed({ kind: "hole", hole, start, end: start });
    }
    if (cursor.take("^")) return fixed({ kind: "lineStart", ...cursor.rangeFrom(start) });
    if (cursor.take("$")) return fixed({ kind: "lineEnd", ...cursor.rangeFrom(start) });
    if (cursor.take("(")) return this.parseGroup(start, depth + 1);
    if (cursor.take("[")) return repeatable({ kind: "class", set: parseClass(this.context, start, 0), ...cursor.rangeFrom(start) });
    if (cursor.take(".")) return repeatable({ kind: "dot", ...cursor.rangeFrom(start) });
    if (cursor.take("\\")) return this.parseEscape(start);
    if (this.isQuantifierNext()) cursor.fail("there is nothing to repeat before this quantifier", start, "escape the character to match it: `\\*`, `\\+`, `\\?`, `\\{`");
    if (cursor.points && isOneOf(cursor.peek(), "{}]")) {
      const text = String.fromCharCode(cursor.peek());
      cursor.fail(`with the flag u or v, a lone \`${text}\` is an error`, start, `write \`\\${text}\` for the character`);
    }
    return repeatable({ kind: "char", char: cursor.takeChar(), ...cursor.rangeFrom(start) });
  }

  private parseEscape(start: number): Term {
    const context = this.context;
    const cursor: Cursor = this.cursor;
    if (cursor.take("b")) return fixed({ kind: "wordBoundary", negated: false, ...cursor.rangeFrom(start) });
    if (cursor.take("B")) return fixed({ kind: "wordBoundary", negated: true, ...cursor.rangeFrom(start) });
    const index = this.takeReference(start);
    if (index !== undefined) return repeatable({ kind: "reference", index, ...cursor.rangeFrom(start) });
    if (cursor.isNext("k") && (cursor.points || context.hasNames)) {
      cursor.position++;
      cursor.expect("<", "`\\k` needs the name of a group, as in `\\k<name>`", start);
      const name = this.parseName(start);
      const reference = { name, ...cursor.rangeFrom(start) };
      this.namedReferences.push(reference);
      return repeatable({ kind: "namedReference", ...reference });
    }
    if (cursor.isNext("k<")) this.refuseBrokenName(start);
    const set = parseClassEscape(context, start);
    if (set !== undefined) {
      if (set.kind === "property" && context.tables.isStringProperty(set.expression)) checkStringProperty(context, set);
      return repeatable({ kind: "class", set, ...cursor.rangeFrom(start) });
    }
    return repeatable({ kind: "char", char: parseCharEscape(context, "term", start), ...cursor.rangeFrom(start) });
  }

  /** `\1` and above. Without u and v a number above the count of groups is an octal escape. */
  private takeReference(start: number): number | undefined {
    const cursor: Cursor = this.cursor;
    if (!isDigit(cursor.peek()) || cursor.isNext("0")) return undefined;
    let index = 0;
    let digits = 0;
    for (; isDigit(cursor.peek(digits)); digits++) index = Math.min(index * 10 + cursor.peek(digits) - 0x30, Number.MAX_SAFE_INTEGER);
    if (index > this.groupTotal) {
      if (!cursor.points) return undefined;
      cursor.position += digits;
      cursor.fail(`the pattern has no group ${index}`, start);
    }
    cursor.position += digits;
    return index;
  }

  private parseGroup(start: number, depth: number): Term {
    const cursor: Cursor = this.cursor;
    if (!cursor.take("?")) return this.parseCapture(start, depth, undefined);
    if (cursor.take(":")) return this.parsePlainGroup(start, depth, undefined);
    if (cursor.take("=")) return this.parseLook(start, depth, false, false);
    if (cursor.take("!")) return this.parseLook(start, depth, false, true);
    if (cursor.take("<=")) return this.parseLook(start, depth, true, false);
    if (cursor.take("<!")) return this.parseLook(start, depth, true, true);
    if (cursor.take("<")) {
      const nameStart = cursor.position;
      const name = this.parseName(start);
      return this.parseCapture(start, depth, { name, start: nameStart, end: cursor.position - 1 });
    }
    return this.parsePlainGroup(start, depth, this.parseModifiers(start));
  }

  private parseCapture(start: number, depth: number, label: (TextRange & { readonly name: string }) | undefined): Term {
    const index = this.groups.length + 1;
    this.groups.push(label === undefined ? { index } : { index, name: label.name });
    const body = this.parseChoice(depth);
    this.closeGroup(start);
    const names = new Map(body.names);
    if (label !== undefined) {
      const inner = names.get(label.name);
      if (inner !== undefined) this.cursor.fail(`two groups named \`${label.name}\` can take part in one match`, inner.start);
      names.set(label.name, { start: label.start, end: label.end });
    }
    const node: Syntax = {
      kind: "group",
      index,
      ...(label !== undefined ? { name: label.name } : {}),
      body: body.node,
      ...this.cursor.rangeFrom(start),
    };
    return { node, names, repeatable: true };
  }

  private parsePlainGroup(start: number, depth: number, modifiers: Modifiers | undefined): Term {
    const { node: body, names } = this.parseChoice(depth);
    this.closeGroup(start);
    const range = this.cursor.rangeFrom(start);
    return { node: { kind: "plainGroup", ...(modifiers !== undefined ? { modifiers } : {}), body, ...range }, names, repeatable: true };
  }

  /** Without u and v a lookahead can be repeated; a lookbehind never can. */
  private parseLook(start: number, depth: number, behind: boolean, negated: boolean): Term {
    const groupsBefore = this.groups.length;
    const { node: body, names } = this.parseChoice(depth);
    this.closeGroup(start);
    const node: Syntax = { kind: "look", behind, negated, body, groupsBefore, groupsAfter: this.groups.length, ...this.cursor.rangeFrom(start) };
    return { node, names, repeatable: !behind && !this.cursor.points };
  }

  private closeGroup(start: number): void {
    this.cursor.expect(")", "this group has no closing parenthesis", start);
  }

  /** `ims-ims:` after `(?`. */
  private parseModifiers(start: number): Modifiers {
    const cursor: Cursor = this.cursor;
    const modifiers: { ignoreCase?: boolean; multiline?: boolean; dotAll?: boolean } = {};
    let on = true;
    let written = 0;
    while (!cursor.take(":")) {
      if (on && cursor.take("-")) {
        on = false;
        continue;
      }
      const flag = cursor.isNext("i") ? "ignoreCase" : cursor.isNext("m") ? "multiline" : cursor.isNext("s") ? "dotAll" : undefined;
      if (flag === undefined) {
        cursor.failNext("`(?` starts `(?:`, `(?=`, `(?!`, `(?<=`, `(?<!`, `(?<name>` or the flags i, m and s, as in `(?i:`", start, "escape the parenthesis to match it: `\\(`");
      }
      if (modifiers[flag] !== undefined) cursor.fail("a flag stands twice in this group", start);
      modifiers[flag] = on;
      written++;
      cursor.position++;
    }
    if (!on && written === 0) cursor.fail("this group changes no flag", start, "write `(?:…)`");
    return modifiers;
  }

  /** The name of a group and its closing bracket. */
  private parseName(start: number): string {
    const context = this.context;
    const cursor: Cursor = this.cursor;
    let name = "";
    while (!cursor.take(">")) {
      const point = this.takeNameChar(start);
      if (!this.isNameChar(point, name === "")) cursor.fail("the name of a group is an identifier between `<` and `>`", start);
      name += String.fromCodePoint(point);
    }
    if (name === "") cursor.fail("the name of a group is missing", start);
    return name;
  }

  private isNameChar(point: number, first: boolean): boolean {
    const { tables } = this.context;
    if (point === 0x24 || point === 0x5f) return true;
    if (first) return tables.isIdentifierStart(point);
    return point === 0x200c || point === 0x200d || tables.isIdentifierPart(point);
  }

  /**
   * Without u, v and named groups, `\k` is the letter k and `<` a character. The engine of the
   * guest reads a name there all the same, and refuses the pattern when an escape in it is
   * broken. The cursor is before the `k`, and stays there.
   */
  private refuseBrokenName(start: number): void {
    const cursor: Cursor = this.cursor;
    const mark = cursor.mark();
    cursor.position += 2;
    for (let first = true; cursor.peek() >= 0 && this.isNameChar(this.takeNameChar(start), first); first = false);
    cursor.reset(mark);
  }

  /** In a name, pairs of halves and `\u{…}` are read as with the flag u, whatever the flags are. */
  private takeNameChar(start: number): number {
    const cursor: Cursor = this.cursor;
    if (cursor.peek() < 0) cursor.failNext("the name of this group has no closing `>`", start);
    if (cursor.take("\\")) {
      const point = cursor.take("u") ? takeUnicodeEscape(cursor, true, start) : undefined;
      return point ?? cursor.failNext("an escape in the name of a group is `\\uXXXX` or `\\u{…}`", start, undefined, cursor.countHex(4));
    }
    const unit = cursor.peek();
    const point = joinHalves(unit, cursor.peek(1));
    cursor.position += point === unit ? 1 : 2;
    return point;
  }

  // ---- quantifiers ------------------------------------------------------------------

  private isQuantifierNext(): boolean {
    return isOneOf(this.cursor.peek(), "*+?") || this.peekCounts() !== undefined;
  }

  private parseQuantifier(term: Term, start: number, groupsBefore: number): Syntax {
    const cursor: Cursor = this.cursor;
    const operator = cursor.position;
    const counts = this.takeCounts();
    if (counts === undefined) {
      if (cursor.points && cursor.isNext("{")) {
        let counted = 1;
        while (isDigit(cursor.peek(counted)) || cursor.peek(counted) === 0x2c) counted++;
        cursor.failNext("with the flag u or v, a lone `{` is an error", operator, "write `\\{` for the character", counted);
      }
      return term.node;
    }
    if (!term.repeatable) cursor.fail("what stands before this quantifier cannot be repeated", operator);
    const lazy = cursor.take("?");
    const [min, max] = counts;
    if (max < min) cursor.fail("the bounds of this repetition are in the wrong order", operator);
    if (min > MAX_COUNT || (max > MAX_COUNT && max !== Infinity)) {
      this.unsupported.push({
        code: "MT2504",
        severity: "error",
        range: cursor.rangeFrom(operator),
        message: `a repetition counts to ${MAX_COUNT} at most`,
        help: "write a smaller count, or test the length of the text",
      });
    }
    return { kind: "repeat", body: term.node, min, max, lazy, groupsBefore, groupsAfter: this.groups.length, ...cursor.rangeFrom(start) };
  }

  private takeCounts(): readonly [min: number, max: number] | undefined {
    const cursor: Cursor = this.cursor;
    if (cursor.take("*")) return [0, Infinity];
    if (cursor.take("+")) return [1, Infinity];
    if (cursor.take("?")) return [0, 1];
    const counts = this.peekCounts();
    if (counts === undefined) return undefined;
    cursor.position += counts.length;
    return [counts.min, counts.max];
  }

  /** `{n}`, `{n,}` or `{n,m}`; any other text after a brace is no quantifier. */
  private peekCounts(): { readonly min: number; readonly max: number; readonly length: number } | undefined {
    const cursor: Cursor = this.cursor;
    if (!cursor.isNext("{")) return undefined;
    let at = 1;
    const number = (): number | undefined => {
      const first = at;
      let value = 0;
      for (; isDigit(cursor.peek(at)); at++) value = value * 10 + cursor.peek(at) - 0x30;
      // A count without a last digit in the range of a double is above the limit all the same.
      return at === first ? undefined : Math.min(value, Number.MAX_VALUE);
    };
    const min = number();
    if (min === undefined) return undefined;
    let max: number = min;
    if (cursor.peek(at) === 0x2c) {
      at++;
      max = number() ?? Infinity;
    }
    return cursor.peek(at) === 0x7d ? { min, max, length: at + 1 } : undefined;
  }
}

function fixed(node: Syntax): Term {
  return { node, names: NO_NAMES, repeatable: false };
}

function repeatable(node: Syntax): Term {
  return { node, names: NO_NAMES, repeatable: true };
}

/** Counts the groups before the parse: the meaning of `\1` and `\k` depends on groups that follow. */
function countGroups(text: string, nestedClasses: boolean): { readonly total: number; readonly hasNames: boolean } {
  let total = 0;
  let hasNames = false;
  let classDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === "\\") i++;
    else if (char === "[") classDepth = nestedClasses ? classDepth + 1 : 1;
    else if (char === "]") classDepth = Math.max(classDepth - 1, 0);
    else if (char === "(" && classDepth === 0) {
      const named = text.startsWith("(?<", i) && !isOneOf(text.charCodeAt(i + 3), "=!");
      if (named) hasNames = true;
      if (named || text.charAt(i + 1) !== "?") total++;
    }
  }
  return { total, hasNames };
}
