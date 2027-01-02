// Tokens of the MIR text form. The lexical rules are in the grammar comment of print.ts.

const PUNCTUATION = [
  // A longer mark comes before its prefix.
  "->", "=>", "::",
  "{", "}", "(", ")", "[", "]", "<", ">", ",", ":", ";", ".", "=", "?", "#", "@", "%", "&", "*", "-",
] as const;

export type Punct = (typeof PUNCTUATION)[number];

interface Extent {
  /** Half-open range of UTF-16 offsets. */
  readonly start: number;
  readonly end: number;
  /** A blank, a comment or a line break stands before the token. */
  readonly spaced: boolean;
}

export type Token = Extent &
  (
    | { readonly kind: "identifier"; readonly text: string }
    | { readonly kind: "string"; readonly value: string }
    | { readonly kind: "int"; readonly value: bigint }
    /** A number with a fraction or an exponent. `nan` and `inf` are identifiers. */
    | { readonly kind: "float"; readonly value: number }
    | { readonly kind: "label"; readonly id: number }
    | { readonly kind: "punct"; readonly text: Punct }
    /** One or more line breaks. */
    | { readonly kind: "newline" }
    /** The last token of every text. */
    | { readonly kind: "end" }
  );

type Body = Token extends infer T ? (T extends Token ? Omit<T, keyof Extent> : never) : never;

export interface LexError {
  readonly message: string;
  readonly start: number;
  readonly end: number;
}

export interface Lexed {
  readonly tokens: readonly Token[];
  readonly errors: readonly LexError[];
}

/** Classes of one code point, the same as in the identifiers print-names.ts leaves unquoted. */
const ID_START = /^[\p{ID_Start}$_]$/u;
const ID_CONTINUE = /^[\p{ID_Continue}$]$/u;

export function lex(text: string): Lexed {
  return new Lexer(text).run();
}

class Lexer {
  private readonly tokens: Token[] = [];
  private readonly errors: LexError[] = [];
  private at = 0;
  private spaced = false;

  constructor(private readonly text: string) {}

  run(): Lexed {
    while (this.at < this.text.length) this.step();
    this.push(this.at, { kind: "end" });
    return { tokens: this.tokens, errors: this.errors };
  }

  private step(): void {
    const { text, at } = this;
    const c = text[at] ?? "";
    if (isLineBreak(c)) return this.lineBreak();
    if (c === " " || c === "\t") return this.blank(at + 1);
    if (text.startsWith("//", at)) return this.blank(this.scan(at, (d) => !isLineBreak(d)));
    if (c === '"') return this.string();
    if (c === "'") return this.label();
    if (isDigit(c) || (c === "-" && isDigit(text[at + 1]))) return this.number();
    const point = this.codePoint(at);
    if (ID_START.test(point)) return this.identifier();
    const punct = PUNCTUATION.find((mark) => text.startsWith(mark, at));
    if (punct !== undefined) return this.push(at + punct.length, { kind: "punct", text: punct });
    this.error(`unexpected character ${JSON.stringify(point)}`, at + point.length);
  }

  private blank(end: number): void {
    this.at = end;
    this.spaced = true;
  }

  private lineBreak(): void {
    if (this.tokens.at(-1)?.kind === "newline") return this.blank(this.at + 1);
    this.push(this.at + 1, { kind: "newline" });
    this.spaced = true;
  }

  private identifier(): void {
    let end = this.at;
    for (let point = this.codePoint(end); ID_CONTINUE.test(point); point = this.codePoint(end)) end += point.length;
    // `$` and `_` start an identifier, and both continue one, so the text is not empty.
    this.push(end, { kind: "identifier", text: this.text.slice(this.at, end) });
  }

  private string(): void {
    const { text, at } = this;
    let end = at + 1;
    while (end < text.length && text[end] !== '"' && !isLineBreak(text[end] ?? "")) end += text[end] === "\\" ? 2 : 1;
    if (text[end] !== '"') return this.error("the string is not closed on its line", Math.min(end, text.length));
    const value = parseString(text.slice(at, end + 1));
    if (value === null) return this.error("malformed string: expected JSON string syntax", end + 1);
    this.push(end + 1, { kind: "string", value });
  }

  private label(): void {
    const { text, at } = this;
    const end = text[at + 1] === "l" ? this.scan(at + 2, isDigit) : at + 1;
    const id = Number(text.slice(at + 2, end));
    if (end <= at + 2 || !Number.isSafeInteger(id)) return this.error("expected a label such as 'l0", Math.max(end, at + 1));
    this.push(end, { kind: "label", id });
  }

  private number(): void {
    const { text, at } = this;
    let end = this.scan(text[at] === "-" ? at + 1 : at, isDigit);
    // A projection `.0`, a reference `#1` and a note `@1` take the digits alone: `_1.0.1` has no fraction.
    const last = this.tokens.at(-1);
    const whole = last?.kind === "punct" && (last.text === "." || last.text === "#" || (last.text === "@" && !this.spaced));
    const digits = end;
    if (!whole) {
      if (text[end] === "." && isDigit(text[end + 1])) end = this.scan(end + 1, isDigit);
      end = this.exponent(end);
    }
    const number = text.slice(at, end);
    this.push(end, end === digits ? { kind: "int", value: BigInt(number) } : { kind: "float", value: Number(number) });
  }

  /** The end of an exponent that starts at `from`, or `from` when there is none. */
  private exponent(from: number): number {
    const mark = this.text[from];
    if (mark !== "e" && mark !== "E") return from;
    const sign = this.text[from + 1];
    const digits = sign === "+" || sign === "-" ? from + 2 : from + 1;
    return isDigit(this.text[digits]) ? this.scan(digits, isDigit) : from;
  }

  private scan(from: number, accepts: (c: string) => boolean): number {
    let end = from;
    while (end < this.text.length && accepts(this.text[end] ?? "")) end++;
    return end;
  }

  /** Empty at the end of the text. */
  private codePoint(at: number): string {
    const point = this.text.codePointAt(at);
    return point === undefined ? "" : String.fromCodePoint(point);
  }

  private push(end: number, body: Body): void {
    this.tokens.push({ ...body, start: this.at, end, spaced: this.spaced });
    this.at = end;
    this.spaced = false;
  }

  private error(message: string, end: number): void {
    this.errors.push({ message, start: this.at, end });
    this.at = end;
  }
}

function parseString(text: string): string | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}

/** The line breaks of SourceMap, so that a token is on the line its position names. */
function isLineBreak(c: string): boolean {
  return c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
}
