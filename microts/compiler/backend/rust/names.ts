import { assert } from "../../support/assert.ts";

// Rust identifiers from arbitrary source names. Output is ASCII: a TypeScript identifier
// may use characters that Rust's identifier tables reject or normalise, so every
// character outside [A-Za-z0-9_] is replaced. Two source names can map to one Rust name;
// NameScope separates them.

/** Strict and reserved keywords of editions 2018 to 2024, except the path keywords. */
const KEYWORDS: ReadonlySet<string> = new Set([
  "as", "break", "const", "continue", "else", "enum", "extern", "false", "fn", "for", "if",
  "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "static",
  "struct", "trait", "true", "type", "unsafe", "use", "where", "while",
  "async", "await", "dyn",
  "abstract", "become", "box", "do", "final", "gen", "macro", "override", "priv", "try",
  "typeof", "unsized", "virtual", "yield",
]);

/** Keywords that name a path root. They have no raw form. */
const PATH_KEYWORDS: ReadonlySet<string> = new Set(["self", "Self", "super", "crate"]);

const RAW = "r#";

/** The Rust identifier for a source name: invalid characters replaced, keywords escaped. */
export function ident(name: string): string {
  return finish(asciiName(name));
}

/** `rowCount` → `row_count`, `HTTPServer` → `http_server`. A leading underscore is kept. */
export function snakeCase(name: string): string {
  const lead = name.startsWith("_") ? "_" : "";
  return finish(lead + words(name).join("_"));
}

/** `row-count` → `RowCount`, `HTTPServer` → `HttpServer`. */
export function camelCase(name: string): string {
  return finish(joinCamel(words(name)));
}

/** `rowCount` → `ROW_COUNT`. */
export function screamingCase(name: string): string {
  return finish(words(name).join("_").toUpperCase());
}

/** Whether the text can name a definition or a binding in Rust source. */
export function isIdent(text: string): boolean {
  const raw = text.startsWith(RAW);
  const name = raw ? text.slice(RAW.length) : text;
  if (name === "" || name === "_" || isDigit(name.charCodeAt(0))) return false;
  for (let i = 0; i < name.length; i++) {
    if (!isWordChar(name.charCodeAt(i))) return false;
  }
  return !PATH_KEYWORDS.has(name) && (raw || !KEYWORDS.has(name));
}

/** Whether the text can be one segment of a path. */
export function isPathSegment(text: string): boolean {
  return PATH_KEYWORDS.has(text) || isIdent(text);
}

/** The case rustc's naming lints expect of a scope: types and variants are in camel case. */
export type NameStyle = "snake" | "camel";

/**
 * Hands out identifiers that are unique within one Rust namespace: the first request for
 * a name gets it unchanged, later ones get `_2`, `_3`, … in request order, which becomes
 * `self_2` after `self_`. In camel case the number follows the name directly, except after
 * a digit: `Row2`, `V1_2`, and `Self2` after `Self_`.
 */
export class NameScope {
  /** Without `r#`: `r#row` and `row` are one identifier. */
  private readonly used: Set<string>;
  private readonly nextSuffix = new Map<string, number>();

  /** The reserved names count as handed out. */
  constructor(reserved: Iterable<string> = [], private readonly style: NameStyle = "snake") {
    this.used = new Set(Array.from(reserved, plain));
  }

  /** `wanted` is a Rust identifier, as returned by the functions above. */
  unique(wanted: string): string {
    assert(isIdent(wanted), `not a Rust identifier: ${wanted}`);
    const base = plain(wanted);
    if (!this.used.has(base)) {
      this.used.add(base);
      return wanted;
    }
    let suffix = this.nextSuffix.get(base) ?? 2;
    const stem = this.style === "snake" ? snakeStem(base) : camelStem(base);
    while (this.used.has(`${stem}${suffix}`)) suffix++;
    this.nextSuffix.set(base, suffix + 1);
    const name = `${stem}${suffix}`;
    this.used.add(name);
    return name;
  }
}

/** One underscore parts the number from the name: rustc takes two for a name in another case. */
function snakeStem(name: string): string {
  return name.endsWith("_") ? name : `${name}_`;
}

/** What a number can follow: `Self_` loses the underscore that made it an identifier. */
function camelStem(name: string): string {
  const last = name.length - 1;
  if (isDigit(name.charCodeAt(last))) return `${name}_`;
  return name.endsWith("_") && isLower(name.charCodeAt(last - 1)) ? name.slice(0, last) : name;
}

/** The identifier without the raw prefix. */
function plain(name: string): string {
  return name.startsWith(RAW) ? name.slice(RAW.length) : name;
}

function finish(name: string): string {
  if (name === "" || name === "_") return "__";
  if (PATH_KEYWORDS.has(name)) return `${name}_`;
  if (KEYWORDS.has(name)) return RAW + name;
  return isDigit(name.charCodeAt(0)) ? `_${name}` : name;
}

/** Non-ASCII characters become `u<hex>`, other invalid characters `_`. */
function asciiName(name: string): string {
  let out = "";
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x80) out += `u${code.toString(16)}`;
    else out += isWordChar(code) ? char : "_";
  }
  return out;
}

/** Lower-case words, split at separators, at `aB` and before the last capital of `ABc`. */
function words(name: string): string[] {
  const text = asciiName(name);
  const out: string[] = [];
  let word = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === UNDERSCORE) {
      if (word !== "") out.push(word);
      word = "";
      continue;
    }
    const startsWord =
      word !== "" && isUpper(code) && (!isUpper(text.charCodeAt(i - 1)) || isLower(text.charCodeAt(i + 1)));
    if (startsWord) {
      out.push(word);
      word = "";
    }
    word += text.charAt(i).toLowerCase();
  }
  if (word !== "") out.push(word);
  return out;
}

/** An underscore stays between two digits, so that `v1_2` and `v12` remain distinct. */
function joinCamel(parts: readonly string[]): string {
  let out = "";
  for (const part of parts) {
    const digits = isDigit(part.charCodeAt(0)) && isDigit(out.charCodeAt(out.length - 1));
    out += (digits ? "_" : "") + part.charAt(0).toUpperCase() + part.slice(1);
  }
  return out;
}

const UNDERSCORE = 0x5f;

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}
function isUpper(code: number): boolean {
  return code >= 0x41 && code <= 0x5a;
}
function isLower(code: number): boolean {
  return code >= 0x61 && code <= 0x7a;
}
function isWordChar(code: number): boolean {
  return isDigit(code) || isUpper(code) || isLower(code) || code === UNDERSCORE;
}
