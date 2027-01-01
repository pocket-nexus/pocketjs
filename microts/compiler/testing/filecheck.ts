// A matcher for printed IR with the directives of LLVM FileCheck. Directives are read from
// line comments of a check file and matched in order against an input text. Differences
// from LLVM:
// - Regexes are JavaScript regexes with the `u` flag, not POSIX ones.
// - A match lies within one input line, so `.`, `\s` and `[^x]` do not cross a line break.
//   `^` and `$` match at the ends of an input line, not where the scanned text starts or ends.
// - CHECK-NEXT looks at the next line only. LLVM rejects an earlier match on the same line.
// - CHECK-NEXT, CHECK-SAME and CHECK-EMPTY may follow a CHECK-DAG group that starts the file.
// - A variable in a CHECK-NOT has the value from before the match that ends its range.
// - The end of the input is not an empty line for CHECK-EMPTY.

import { assert, unreachable } from "../support/assert.ts";
import { canonical, compile, location, parseChecks, splitLines } from "./filecheck-parse.ts";
import type {
  CheckDirective,
  CheckFailure,
  CheckFile,
  CheckPattern,
  FileCheckOptions,
  PatternDirective,
} from "./filecheck-parse.ts";

export { parseChecks } from "./filecheck-parse.ts";
export type { CheckDirective, CheckFailure, CheckFile, CheckPattern, FileCheckOptions } from "./filecheck-parse.ts";

export type CheckResult = { readonly ok: true } | { readonly ok: false; readonly failures: readonly CheckFailure[] };

export function fileCheck(source: string, input: string, options: FileCheckOptions = {}): CheckResult {
  return runChecks(parseChecks(source, options), input);
}

/** All failure messages of a result, separated by blank lines; "" when it is ok. */
export function formatFailures(result: CheckResult): string {
  return result.ok ? "" : result.failures.map((f) => f.message).join("\n\n");
}

/** Zero-based line, and column in the canonical form of that line. */
interface Position {
  readonly line: number;
  readonly column: number;
}

interface Range {
  readonly start: Position;
  readonly end: Position;
}

interface Match extends Range {
  readonly captures: readonly (readonly [name: string, value: string])[];
}

interface PendingNot {
  readonly directive: PatternDirective;
  readonly regExp: RegExp;
}

export function runChecks(checks: CheckFile, input: string): CheckResult {
  const failures = checks.errors.length > 0 ? checks.errors : matchInput(checks, input);
  return failures.length === 0 ? { ok: true } : { ok: false, failures };
}

function matchInput(checks: CheckFile, input: string): readonly CheckFailure[] {
  if (input !== "" || checks.allowEmptyInput) return new Matcher(checks, input).run();
  // A CHECK-NOT holds for an empty input, which hides a printer that printed nothing.
  const reason = "the input is empty";
  return [{ directive: checks.prefixes.join(", "), line: 0, reason, message: `${checks.path ?? "check file"}: ${reason}` }];
}

class Matcher {
  /** The input lines as written, for messages. */
  private readonly shown: readonly string[];
  private readonly lines: readonly string[];
  private readonly variables = new Map<string, string>();
  private readonly failures: CheckFailure[] = [];

  constructor(
    private readonly checks: CheckFile,
    input: string,
  ) {
    const lines = splitLines(input);
    // A final line break ends the last line, it does not start an empty one.
    if (lines.at(-1) === "") lines.pop();
    this.shown = lines;
    this.lines = lines.map((l) => canonical(l, checks.strictWhitespace));
  }

  /**
   * Labels are located first and split the input. The directives between two labels match
   * between them, and a failure there ends only that block.
   */
  run(): readonly CheckFailure[] {
    let from: Position = { line: 0, column: 0 };
    let block: CheckDirective[] = [];
    for (const directive of this.checks.directives) {
      if (directive.kind !== "label") {
        block.push(directive);
        continue;
      }
      const label = this.search(directive, from, this.end());
      // Without this label the extent of the block before it is unknown.
      if (label === undefined) return this.failures;
      this.runBlock(block, { start: from, end: label.start });
      from = label.end;
      block = [];
    }
    this.runBlock(block, { start: from, end: this.end() });
    return this.failures;
  }

  private end(): Position {
    return { line: this.lines.length, column: 0 };
  }

  private runBlock(directives: readonly CheckDirective[], range: Range): void {
    let at = range.start;
    let nots: PendingNot[] = [];
    let group: PatternDirective[] = [];
    for (const [index, directive] of directives.entries()) {
      if (directive.kind === "not") {
        // Variables have the values of this point in the check file, not those of the next match.
        const regExp = this.instantiate(directive);
        if (regExp === undefined) return;
        nots.push({ directive, regExp });
        continue;
      }
      let match: Range | undefined;
      if (directive.kind === "dag") {
        group.push(directive);
        if (directives[index + 1]?.kind === "dag") continue;
        match = this.matchGroup(group, at, range.end);
        group = [];
      } else {
        match = this.matchOne(directive, at, range.end);
      }
      if (match === undefined || !this.checkNots(nots, at, match.start)) return;
      nots = [];
      at = match.end;
    }
    this.checkNots(nots, at, range.end);
  }

  private matchOne(directive: CheckDirective, from: Position, to: Position): Range | undefined {
    const next: Position = { line: from.line + 1, column: 0 };
    switch (directive.kind) {
      case "check":
      case "label":
      case "not":
      case "dag":
        return this.search(directive, from, to);
      case "next":
        return this.search(directive, next, earlier({ line: next.line + 1, column: 0 }, to), from);
      case "same":
        return this.search(directive, from, earlier(next, to));
      case "empty":
        if (next.line < to.line && this.lines[next.line] === "") return { start: next, end: next };
        this.fail(directive, "the next line is not empty", this.excerpt("next input line", next));
        return undefined;
      case "count": {
        let match = this.search(directive, from, to, from, `found 0 of ${directive.count} matches`);
        const start = match?.start;
        for (let n = 1; n < directive.count && match !== undefined; n++) {
          match = this.search(directive, match.end, to, match.end, `found ${n} of ${directive.count} matches`);
        }
        return match !== undefined && start !== undefined ? { start, end: match.end } : undefined;
      }
      default:
        return unreachable(directive, "directive");
    }
  }

  /** Each directive takes the first match that overlaps no match of the group. */
  private matchGroup(group: readonly PatternDirective[], from: Position, to: Position): Range | undefined {
    const taken: Range[] = [];
    for (const directive of group) {
      const regExp = this.instantiate(directive);
      if (regExp === undefined) return undefined;
      let match = this.find(regExp, from, to);
      for (let other = overlapping(taken, match); other !== undefined; other = overlapping(taken, match)) {
        match = this.find(regExp, other.end, to);
      }
      if (match === undefined) {
        this.failSearch(directive, regExp, from, to, from);
        return undefined;
      }
      this.bind(match);
      taken.push(match);
    }
    const [first] = taken;
    assert(first !== undefined, "a CHECK-DAG group has a directive");
    return taken.reduce((a: Range, b) => ({ start: earlier(a.start, b.start), end: later(a.end, b.end) }), first);
  }

  private checkNots(nots: readonly PendingNot[], from: Position, to: Position): boolean {
    let ok = true;
    for (const { directive, regExp } of nots) {
      const match = this.find(regExp, from, to);
      if (match === undefined) continue;
      ok = false;
      const scan = this.excerpt("scanning started at input line", from);
      this.fail(directive, "excluded text was found", [...scan, ...this.excerpt("found at input line", match.start)]);
    }
    return ok;
  }

  /** Finds the pattern, binds its captures, and reports a failure when it is not there. */
  private search(
    directive: PatternDirective,
    from: Position,
    to: Position,
    shownFrom = from,
    reason?: string,
  ): Range | undefined {
    const regExp = this.instantiate(directive);
    if (regExp === undefined) return undefined;
    const match = this.find(regExp, from, to);
    if (match === undefined) this.failSearch(directive, regExp, from, to, shownFrom, reason);
    else this.bind(match);
    return match;
  }

  /** The first match inside [from, to). */
  private find(regExp: RegExp, from: Position, to: Position): Match | undefined {
    for (let line = from.line; line <= to.line && line < this.lines.length; line++) {
      if (line === to.line && to.column === 0) return undefined;
      const text = this.lines[line] ?? "";
      const scan = line === to.line ? endingBefore(regExp, text.slice(to.column)) : regExp;
      scan.lastIndex = line === from.line ? from.column : 0;
      const match = scan.exec(text);
      if (match === null) continue;
      const end = match.index + match[0].length;
      const captures = Object.entries(match.groups ?? {}).map(([name, value]) => [name, value ?? ""] as const);
      return { start: { line, column: match.index }, end: { line, column: end }, captures };
    }
    return undefined;
  }

  private bind(match: Match): void {
    for (const [name, value] of match.captures) this.variables.set(name, value);
  }

  private instantiate(directive: PatternDirective): RegExp | undefined {
    const own = new Set<string>();
    for (const part of directive.pattern.parts) {
      if (part.kind === "capture") own.add(part.name);
      if (part.kind !== "use" || own.has(part.name) || this.variables.has(part.name)) continue;
      // The parser has seen a definition, so the directive that holds it failed in an earlier block.
      this.fail(directive, `variable ${part.name} has no value: its definition did not match`, []);
      return undefined;
    }
    return compile(directive.pattern, (name) => this.variables.get(name) ?? "");
  }

  // -------------------------------------------------------------------------------------
  // Failure messages

  private failSearch(
    directive: PatternDirective,
    regExp: RegExp,
    from: Position,
    to: Position,
    shownFrom: Position,
    reason = missingReason(directive.kind),
  ): void {
    const details = this.excerpt("scanning started at input line", shownFrom);
    if (directive.kind === "next") details.push(...this.excerpt("next input line", from));
    const elsewhere = this.find(regExp, { line: 0, column: 0 }, this.end());
    if (elsewhere !== undefined) {
      const taken = this.find(regExp, from, to);
      const title = taken !== undefined ? "another directive of the group took the match at" : "the pattern matches outside the scanned text, at";
      details.push(...this.excerpt(`${title} input line`, (taken ?? elsewhere).start));
    } else if (directive.kind !== "next") {
      const closest = this.closestLine(directive.pattern, from, to);
      if (closest !== undefined) details.push(...this.excerpt("closest input line", { line: closest, column: 0 }, false));
    }
    this.fail(directive, reason, details);
  }

  private fail(directive: CheckDirective, reason: string, details: readonly string[]): void {
    const out = [`${location(this.checks.path, directive.line)}: ${directive.name}: ${reason}`];
    if (directive.kind !== "empty") {
      out.push(`  pattern: ${directive.pattern.text}`);
      for (const name of new Set(directive.pattern.parts.flatMap((p) => (p.kind === "use" ? [p.name] : [])))) {
        const value = this.variables.get(name);
        if (value !== undefined) out.push(`  with ${name} = ${value}`);
      }
    }
    out.push(...details);
    this.failures.push({ directive: directive.name, line: directive.line, reason, message: out.join("\n") });
  }

  /** A titled input line, with a caret below `at` unless `caret` is false. */
  private excerpt(title: string, at: Position, caret = true): string[] {
    const text = this.shown[at.line];
    if (text === undefined) return [`  ${title}: end of input`];
    const number = String(at.line + 1);
    const out = [`  ${title} ${number}:`, `    ${number} | ${text.replaceAll("\t", " ")}`];
    if (caret) {
      const column = this.checks.strictWhitespace ? at.column : shownColumn(text, at.column);
      out.push(`    ${" ".repeat(number.length)} | ${" ".repeat(column)}^`);
    }
    return out;
  }

  /** The line in [from, to) with the smallest edit distance; undefined when none shares text with the pattern. */
  private closestLine(pattern: CheckPattern, from: Position, to: Position): number | undefined {
    const tokens = pattern.parts.flatMap((part): readonly string[] => {
      const text = part.kind === "literal" ? part.text : part.kind === "use" ? this.variables.get(part.name) : undefined;
      return text !== undefined ? text.split("") : [ANY];
    });
    let best = tokens.filter((t) => t !== ANY).length;
    let closest: number | undefined;
    for (let line = from.line; line <= to.line && line < this.lines.length; line++) {
      const text = this.lines[line] ?? "";
      const start = line === from.line ? from.column : 0;
      const distance = editDistance(tokens, line === to.line ? text.slice(start, to.column) : text.slice(start));
      if (distance >= best) continue;
      best = distance;
      closest = line;
    }
    return closest;
  }
}

function missingReason(kind: PatternDirective["kind"]): string {
  if (kind === "next") return "expected text is not on the next line";
  if (kind === "same") return "expected text is not on the same line";
  return "expected text was not found";
}

/**
 * The regex limited to matches that leave `rest` at the end of the line. The line itself is
 * not cut, because `$` would match at the cut.
 */
function endingBefore(regExp: RegExp, rest: string): RegExp {
  return new RegExp(`${regExp.source}(?=[^]{${[...rest].length}})`, regExp.flags);
}

/** The column in a line as written of a column in its canonical form. */
function shownColumn(text: string, column: number): number {
  let at = 0;
  for (let n = 0; n < column; n++) at += /^[ \t]+|^[^]/.exec(text.slice(at))?.[0].length ?? 0;
  return at;
}

function before(a: Position, b: Position): boolean {
  return a.line < b.line || (a.line === b.line && a.column < b.column);
}

function earlier(a: Position, b: Position): Position {
  return before(b, a) ? b : a;
}

function later(a: Position, b: Position): Position {
  return before(a, b) ? b : a;
}

function overlapping(ranges: readonly Range[], match: Range | undefined): Range | undefined {
  return match && ranges.find((r) => before(match.start, r.end) && before(r.start, match.end));
}

/** Stands for a regex in a token list; matches any run of characters at no cost. */
const ANY = "";

/** Edits that turn the tokens into some substring of the text. */
function editDistance(tokens: readonly string[], text: string): number {
  let row = new Array<number>(text.length + 1).fill(0);
  for (const token of tokens) {
    const above = (column: number): number => row[column] ?? 0;
    const next = [token === ANY ? above(0) : above(0) + 1];
    for (let column = 1; column <= text.length; column++) {
      const left = next[column - 1] ?? 0;
      const replaced = above(column - 1) + (token === text.charAt(column - 1) ? 0 : 1);
      next.push(token === ANY ? Math.min(left, above(column)) : Math.min(left + 1, above(column) + 1, replaced));
    }
    row = next;
  }
  return Math.min(...row);
}

// ---------------------------------------------------------------------------------------
// Sections

export interface Section {
  readonly name: string;
  readonly text: string;
  /** 1-based line of the source at which the text starts. */
  readonly line: number;
}

export interface Sections {
  /** The text before the first separator; the whole source when there is none. */
  readonly preamble: string;
  readonly sections: readonly Section[];
}

/** Splits a test file at lines of the form `// --- name` or `# --- name`. Throws on a repeated name. */
export function extractSections(source: string): Sections {
  const starts: { readonly name: string; readonly from: number; readonly textFrom: number; readonly line: number }[] = [];
  let from = 0;
  for (const [index, text] of source.split("\n").entries()) {
    const name = /^(?:\/\/|#) --- +(\S.*?)\s*$/.exec(text)?.[1];
    const textFrom = Math.min(from + text.length + 1, source.length);
    if (name !== undefined) {
      if (starts.some((s) => s.name === name)) throw new Error(`line ${index + 1}: section ${name} is defined twice`);
      starts.push({ name, from, textFrom, line: index + 2 });
    }
    from = textFrom;
  }
  return {
    preamble: source.slice(0, starts[0]?.from),
    sections: starts.map((s, i) => ({ name: s.name, text: source.slice(s.textFrom, starts[i + 1]?.from), line: s.line })),
  };
}
