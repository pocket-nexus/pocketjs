// The directives of a check file: recognition, pattern syntax, and compilation of a pattern
// to a regular expression. filecheck.ts matches them against an input.

import { unreachable } from "../support/assert.ts";

export interface FileCheckOptions {
  /** Prefixes whose directives take part in this run; the file has to use each. Default ["CHECK"]. */
  readonly prefixes?: readonly string[];
  /**
   * Prefixes the file uses in other runs. Only a prefix that extends one of `prefixes`
   * with a dash has to be listed: `CHECK-HIR:` is a malformed directive of `CHECK` otherwise.
   */
  readonly otherPrefixes?: readonly string[];
  /** Blanks match exactly. By default a run of spaces and tabs matches any such run. */
  readonly strictWhitespace?: boolean;
  /** Match an input of length 0 instead of reporting it as a failure. */
  readonly allowEmptyInput?: boolean;
  /** Shown in front of check line numbers in failure messages. */
  readonly path?: string;
}

export type PatternPart =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "regex"; readonly source: string }
  | { readonly kind: "capture"; readonly name: string; readonly source: string }
  | { readonly kind: "use"; readonly name: string };

export interface CheckPattern {
  /** The pattern as written, without surrounding blanks. */
  readonly text: string;
  readonly parts: readonly PatternPart[];
}

interface DirectiveBase {
  /** As written, without the colon: "CHECK-NEXT". */
  readonly name: string;
  /** 1-based line in the check file. */
  readonly line: number;
}

export type CheckDirective = DirectiveBase &
  (
    | { readonly kind: "check" | "next" | "same" | "not" | "dag" | "label"; readonly pattern: CheckPattern }
    | { readonly kind: "count"; readonly count: number; readonly pattern: CheckPattern }
    | { readonly kind: "empty" }
  );

export type PatternDirective = Extract<CheckDirective, { readonly pattern: CheckPattern }>;

export interface CheckFailure {
  /** The directive as written, or the prefixes concerned when the failure has no line. */
  readonly directive: string;
  /** 1-based line in the check file; 0 when the failure concerns the whole file or input. */
  readonly line: number;
  /** One line. */
  readonly reason: string;
  /** The reason with the pattern, the scan start and the closest input line, for a terminal. */
  readonly message: string;
}

export interface CheckFile {
  readonly directives: readonly CheckDirective[];
  /** Malformed directives. `runChecks` returns them as its failures and matches nothing. */
  readonly errors: readonly CheckFailure[];
  readonly prefixes: readonly string[];
  readonly strictWhitespace: boolean;
  readonly allowEmptyInput: boolean;
  readonly path: string | undefined;
}

class PatternError extends Error {}

export function parseChecks(source: string, options: FileCheckOptions = {}): CheckFile {
  const { prefixes = ["CHECK"], otherPrefixes = [], strictWhitespace = false, allowEmptyInput = false, path } = options;
  const directives: CheckDirective[] = [];
  const errors: CheckFailure[] = [];
  const defined = new Set<string>();
  const used = new Set<string>();
  // A longer prefix is tried first: CHECK-HIR before CHECK.
  const ordered = [...prefixes, ...otherPrefixes].sort((a, b) => b.length - a.length);

  for (const [index, text] of splitLines(source).entries()) {
    const found = findPrefix(text, ordered);
    if (found === undefined || !prefixes.includes(found.prefix)) continue;
    used.add(found.prefix);
    const line = index + 1;
    const tail = /^((?:[-_][A-Za-z0-9_]+)*)(:?)(.*)$/.exec(found.rest);
    const suffix = tail?.[1] ?? "";
    const name = found.prefix + suffix;
    try {
      if (found.block) throw new PatternError(`${name} is in a block comment; directives are read from // and # comments`);
      if (tail?.[2] !== ":") throw new PatternError(`expected ':' after ${name}`);
      const directive = parseDirective({ name, line }, suffix, tail[3] ?? "", strictWhitespace, defined);
      const anchored = directive.kind === "next" || directive.kind === "same" || directive.kind === "empty";
      if (anchored && !directives.some((d) => d.kind !== "not")) {
        throw new PatternError(`${name} needs a preceding directive that matches text`);
      }
      directives.push(directive);
    } catch (error) {
      if (!(error instanceof PatternError)) throw error;
      const message = `${location(path, line)}: ${error.message}\n  ${text.trim()}`;
      errors.push({ directive: name, line, reason: error.message, message });
    }
  }
  // A misspelled prefix would otherwise select nothing and report nothing.
  const unused = prefixes.filter((p) => !used.has(p));
  if (unused.length > 0 || prefixes.length === 0) {
    const reason = prefixes.length === 0 ? "no prefix is selected" : `no directive with prefix ${unused.join(" or ")}`;
    errors.push({ directive: unused.join(", "), line: 0, reason, message: `${path ?? "check file"}: ${reason}` });
  }
  return { directives, errors, prefixes, strictWhitespace, allowEmptyInput, path };
}

/** The directive words, written with `_` after the prefix: `CHECK_NOT:`. */
const MISSPELLED = /^_(?:NEXT|SAME|NOT|DAG|LABEL|EMPTY|COUNT[-_]\d+):/;

interface FoundPrefix {
  readonly prefix: string;
  /** The text after the prefix. */
  readonly rest: string;
  /** In a block comment, whose directives are errors: an ignored CHECK-NOT would go unnoticed. */
  readonly block: boolean;
}

/** The first comment of the line that starts with a prefix. */
function findPrefix(line: string, prefixes: readonly string[]): FoundPrefix | undefined {
  for (const marker of line.matchAll(/(\/\/|#|\/\*+|<!--)[ \t]*/g)) {
    const comment = line.slice(marker.index + marker[0].length);
    const block = marker[1] !== "//" && marker[1] !== "#";
    for (const prefix of prefixes) {
      if (!comment.startsWith(prefix)) continue;
      const rest = comment.slice(prefix.length);
      if (/^\w/.test(rest) && !MISSPELLED.test(rest)) continue;
      // Prose in a block comment may start with the prefix; a directive has the colon.
      if (!block || /^[-\w]*:/.test(rest)) return { prefix, rest, block };
    }
  }
  return undefined;
}

function parseDirective(
  base: DirectiveBase,
  suffix: string,
  rest: string,
  strict: boolean,
  defined: Set<string>,
): CheckDirective {
  const text = rest.replace(/^[ \t]+|[ \t]+$/g, "");
  if (suffix === "-EMPTY") {
    if (text !== "") throw new PatternError(`${base.name} takes no pattern`);
    return { ...base, kind: "empty" };
  }
  const kind = patternKind(base.name, suffix);
  if (text === "") throw new PatternError(`${base.name} has an empty pattern`);
  const pattern: CheckPattern = { text, parts: parsePattern(canonical(text, strict)) };
  checkVariables(base.name, kind, pattern, defined);
  checkRegExp(pattern);
  if (kind !== "count") return { ...base, kind, pattern };
  const digits = suffix.slice(COUNT.length);
  const count = Number(digits);
  // Number also reads 0x2 and 1e3.
  if (!/^\d+$/.test(digits) || !Number.isSafeInteger(count) || count < 1) throw new PatternError(`${base.name} needs a positive count`);
  return { ...base, kind, count, pattern };
}

const COUNT = "-COUNT-";

function patternKind(name: string, suffix: string): PatternDirective["kind"] {
  switch (suffix) {
    case "":
      return "check";
    case "-NEXT":
      return "next";
    case "-SAME":
      return "same";
    case "-NOT":
      return "not";
    case "-DAG":
      return "dag";
    case "-LABEL":
      return "label";
    default:
      if (suffix.startsWith(COUNT)) return "count";
      throw new PatternError(`unknown directive ${name}`);
  }
}

function parsePattern(text: string): PatternPart[] {
  const parts: PatternPart[] = [];
  let literal = "";
  let at = 0;
  const push = (part: PatternPart): void => {
    if (literal !== "") parts.push({ kind: "literal", text: literal });
    literal = "";
    parts.push(part);
  };
  while (at < text.length) {
    if (text.startsWith("{{", at)) {
      const end = regexEnd(text, at + 2, "{", "}");
      push({ kind: "regex", source: text.slice(at + 2, end) });
      at = end + 2;
    } else if (text.startsWith("[[", at)) {
      const head = /^([A-Za-z_]\w*)(:|\]\])/.exec(text.slice(at + 2));
      const name = head?.[1];
      if (head === null || name === undefined) {
        throw new PatternError("expected a variable name after '[['; literal brackets are written {{\\[\\[}}");
      }
      const from = at + 2 + head[0].length;
      if (head[2] === ":") {
        const end = regexEnd(text, from, "[", "]");
        push({ kind: "capture", name, source: text.slice(from, end) });
        at = end + 2;
      } else {
        push({ kind: "use", name });
        at = from;
      }
    } else {
      literal += text.charAt(at++);
    }
  }
  if (literal !== "") parts.push({ kind: "literal", text: literal });
  return parts;
}

/**
 * The offset of the doubled `close` that ends a regex. Nested pairs are skipped, so the
 * regex of `{{a{2}}}` is `a{2}` and that of `[[X:[a-z]+]]` is `[a-z]+`.
 */
function regexEnd(text: string, from: number, open: string, close: string): number {
  let depth = 0;
  let inClass = false;
  for (let at = from; at < text.length; at++) {
    const c = text.charAt(at);
    if (c === "\\") {
      // The regexes of a pattern are joined into one, which renumbers its groups.
      if (/[1-9]/.test(text.charAt(at + 1))) {
        throw new PatternError("numbered backreferences are not supported; capture a variable instead");
      }
      at++;
    } else if (inClass) {
      // JavaScript reads `[[:digit:]]` as the class `[:digt` followed by `]`.
      if (/^\[:\w+:\]/.test(text.slice(at))) {
        throw new PatternError("POSIX character classes are not supported; use \\d, \\s, \\w or \\p{...}");
      }
      inClass = c !== "]";
    } else if (/^\(\?<[^=!]/.test(text.slice(at, at + 4))) {
      // Variables are compiled to named groups, so the name could be that of a variable.
      throw new PatternError("named groups are not supported; capture a variable instead");
    } else if (depth === 0 && text.startsWith(close + close, at)) {
      if (at === from) throw new PatternError(`empty regex in '${open}${open}'`);
      return at;
    } else if (c === "[") {
      inClass = true;
    } else if (c === open) {
      depth++;
    } else if (c === close && depth > 0) {
      depth--;
    }
  }
  throw new PatternError(`'${open}${open}' is not closed by '${close}${close}'; escape an unpaired bracket in a regex`);
}

/** Checks the variables of a pattern and adds the ones it defines to `defined`. */
function checkVariables(name: string, kind: PatternDirective["kind"], pattern: CheckPattern, defined: Set<string>): void {
  const own = new Set<string>();
  for (const part of pattern.parts) {
    if (part.kind !== "capture" && part.kind !== "use") continue;
    // Labels are located before any other directive runs, when no variable has a value.
    if (kind === "label") throw new PatternError(`${name} cannot define or use a variable`);
    if (part.kind === "use") {
      if (!own.has(part.name) && !defined.has(part.name)) throw new PatternError(`variable ${part.name} is not defined`);
    } else {
      if (own.has(part.name)) throw new PatternError(`variable ${part.name} is defined twice`);
      own.add(part.name);
    }
  }
  // A CHECK-NOT that holds has matched nothing: its captures are visible only inside it.
  if (kind !== "not") for (const variable of own) defined.add(variable);
}

function checkRegExp(pattern: CheckPattern): void {
  try {
    // Alone first: `a)(b` is valid once it is wrapped in a group.
    for (const part of pattern.parts) if (part.kind === "regex" || part.kind === "capture") new RegExp(part.source, "u");
    compile(pattern, () => "");
  } catch (error) {
    if (error instanceof SyntaxError) throw new PatternError(error.message);
    throw error;
  }
}

export function compile(pattern: CheckPattern, valueOf: (name: string) => string): RegExp {
  const own = new Set<string>();
  let source = "";
  for (const part of pattern.parts) {
    switch (part.kind) {
      case "literal":
        source += escapeRegExp(part.text);
        break;
      case "regex":
        source += `(?:${part.source})`;
        break;
      case "capture":
        own.add(part.name);
        source += `(?<${part.name}>${part.source})`;
        break;
      case "use":
        source += own.has(part.name) ? `\\k<${part.name}>` : escapeRegExp(valueOf(part.name));
        break;
      default:
        return unreachable(part, "pattern part");
    }
  }
  // With `u`, an escape without a meaning is an error and `.` matches a whole code point.
  return new RegExp(source, "gu");
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

export function canonical(text: string, strict: boolean): string {
  return strict ? text : text.replace(/[ \t]+/g, " ");
}

export function splitLines(text: string): string[] {
  return text.split(/\r\n|\n/);
}

export function location(path: string | undefined, line: number): string {
  return path === undefined ? `check line ${line}` : `${path}:${line}`;
}
