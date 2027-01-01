import { bug, unreachable } from "../support/assert.ts";
import { type FileId, Span } from "../support/span.ts";
import type { Punct, Token } from "./lex.ts";

/** Unwinds the parser to the declaration it is in. Never leaves `parseMir`. */
export class ParseFailure {
  constructor(
    /** Null when the cause was reported before. */
    readonly message: string | null,
    readonly start: number,
    readonly end: number,
  ) {}
}

/** Deeper nesting of types, operands or blocks is an error, so that no input exhausts the stack. */
const MAX_DEPTH = 400;

/** A position in the token list with the operations every production uses. */
export class Cursor {
  private index = 0;
  private depth = 0;

  constructor(
    private readonly text: string,
    /** The last token is the end of the text. */
    private readonly tokens: readonly Token[],
    private readonly file: FileId,
  ) {}

  // Position

  get position(): number {
    return this.index;
  }

  /** Runs a parser at another position and returns to this one. */
  at<T>(position: number, run: () => T): T {
    const back = this.index;
    this.index = position;
    try {
      return run();
    } finally {
      this.index = back;
    }
  }

  /** One level of nesting. */
  nested<T>(run: () => T): T {
    if (this.depth === MAX_DEPTH) return this.fail(`nested deeper than ${MAX_DEPTH} levels`);
    this.depth++;
    try {
      return run();
    } finally {
      this.depth--;
    }
  }

  // Tokens

  peek(ahead = 0): Token {
    return this.tokens[this.index + ahead] ?? this.tokens.at(-1) ?? bug("the token list has no end token");
  }

  next(): Token {
    const token = this.peek();
    if (token.kind !== "end") this.index++;
    return token;
  }

  isPunct(mark: Punct, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.kind === "punct" && token.text === mark;
  }

  isWord(word: string, ahead = 0): boolean {
    const token = this.peek(ahead);
    return token.kind === "identifier" && token.text === word;
  }

  isName(ahead = 0): boolean {
    const { kind } = this.peek(ahead);
    return kind === "identifier" || kind === "string";
  }

  takePunct(mark: Punct): boolean {
    const found = this.isPunct(mark);
    if (found) this.next();
    return found;
  }

  takeWord(word: string): boolean {
    const found = this.isWord(word);
    if (found) this.next();
    return found;
  }

  punct(mark: Punct): void {
    if (!this.takePunct(mark)) this.expected(`"${mark}"`);
  }

  word(word: string): void {
    if (!this.takeWord(word)) this.expected(`"${word}"`);
  }

  // Terminals

  name(what: string): string {
    const token = this.peek();
    if (token.kind === "identifier") return this.next(), token.text;
    if (token.kind === "string") return this.next(), token.value;
    return this.expected(what);
  }

  string(what: string): string {
    const token = this.peek();
    if (token.kind !== "string") return this.expected(what);
    this.next();
    return token.value;
  }

  /** An integer that can be a length, an index or an id. */
  count(what: string): number {
    const token = this.peek();
    const value = token.kind === "int" ? Number(token.value) : -1;
    if (value < 0 || !Number.isSafeInteger(value)) return this.expected(what);
    this.next();
    return value;
  }

  number(what: string): number {
    const token = this.peek();
    if (token.kind !== "int" && token.kind !== "float") return this.expected(what);
    this.next();
    return Number(token.value);
  }

  /** One of the keys of `words`: identifiers joined by "-" without blanks. */
  choice<K extends string>(words: Readonly<Record<K, true>>, what: string): K {
    const first = this.peek();
    let text = first.kind === "identifier" ? first.text : "";
    let length = 1;
    for (; this.isPunct("-", length) && !this.peek(length).spaced; length += 2) {
      const part = this.peek(length + 1);
      if (part.kind !== "identifier" || part.spaced) break;
      text += `-${part.text}`;
    }
    if (!isKey(words, text)) return this.expected(`${what} (${Object.keys(words).join(", ")})`);
    for (let i = 0; i < length; i++) this.next();
    return text;
  }

  bool(what: string): boolean {
    return this.choice({ true: true, false: true }, what) === "true";
  }

  // Lists and lines

  /** Items separated by commas up to the closing mark, which is consumed. */
  list<T>(close: Punct, item: () => T): T[] {
    if (this.takePunct(close)) return [];
    const items = this.series(item);
    if (!this.takePunct(close)) this.expected(`"," or "${close}"`);
    return items;
  }

  /** One item or more, separated by commas. */
  series<T>(item: () => T): T[] {
    const items = [item()];
    while (this.takePunct(",")) items.push(item());
    return items;
  }

  endOfLine(): void {
    const { kind } = this.peek();
    if (kind !== "newline" && kind !== "end") this.expected("the end of the line");
    this.next();
  }

  skipNewlines(): void {
    while (this.peek().kind === "newline") this.next();
  }

  // Spans and errors

  spanOf({ start, end }: Token): Span {
    return Span.of(this.file, start, end);
  }

  /** From the start of a token to the end of the last consumed one. */
  spanFrom({ start }: Token): Span {
    const last = this.tokens[this.index - 1];
    return Span.of(this.file, start, Math.max(start, last?.end ?? start));
  }

  expected(what: string): never {
    return this.fail(`expected ${what}, found ${this.describe(this.peek())}`);
  }

  fail(message: string, { start, end }: Token = this.peek()): never {
    throw new ParseFailure(message, start, end);
  }

  private describe(token: Token): string {
    switch (token.kind) {
      case "newline":
        return "the end of the line";
      case "end":
        return "the end of the text";
      case "string":
        return this.text.slice(token.start, token.end);
      case "identifier":
      case "int":
      case "float":
      case "label":
      case "punct":
        return `"${this.text.slice(token.start, token.end)}"`;
      default:
        return unreachable(token, "token");
    }
  }
}

export function isKey<K extends string>(table: Readonly<Record<K, unknown>>, text: string): text is K {
  return Object.hasOwn(table, text);
}
