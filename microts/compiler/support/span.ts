import { assert, CompilerBug } from "./assert.ts";
import { type FileId, idOf, IndexVec } from "./ids.ts";

export type { FileId } from "./ids.ts";

/** A half-open range of UTF-16 offsets in one file, as TypeScript reports positions. */
export interface Span {
  readonly file: FileId;
  readonly start: number;
  readonly end: number;
}

/** The span of a synthesised node. Its file is not in any SourceMap. */
export const NO_SPAN: Span = Object.freeze({ file: idOf<FileId>(-1), start: 0, end: 0 });

export const Span = {
  of(file: FileId, start: number, end: number): Span {
    assert(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end, `invalid span ${start}..${end}`);
    return { file, start, end };
  },

  isNone(span: Span): boolean {
    return span.file === NO_SPAN.file;
  },

  /** The smallest span covering both. NO_SPAN is the identity. */
  merge(a: Span, b: Span): Span {
    if (Span.isNone(a)) return b;
    if (Span.isNone(b)) return a;
    assert(a.file === b.file, "cannot merge spans of two files");
    return { file: a.file, start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) };
  },
};

/** 1-based line and column; the column counts UTF-16 units. */
export interface LineColumn {
  readonly line: number;
  readonly column: number;
}

export interface SourceFile {
  readonly id: FileId;
  /** The path as it was added. */
  readonly path: string;
  readonly text: string;
  /** Offset of the first character of each line; the first entry is 0. */
  readonly lineStarts: readonly number[];
}

export interface CodeFrameOptions {
  /** Unmarked lines shown before and after the span. Default 1. */
  readonly context?: number;
  /** Character of the underline. Default "^". */
  readonly marker?: string;
}

/** A span over more lines than this shows its first lines and its last line. */
const MAX_MARKED_LINES = 5;
const TAB = "    ";

export class SourceMap {
  private readonly files = new IndexVec<FileId, SourceFile>();
  private readonly byPath = new Map<string, FileId>();
  private readonly rootPrefix: string | undefined;

  /** Paths below `root` are displayed relative to it. An empty root is no root. */
  constructor(options: { readonly root?: string } = {}) {
    const { root } = options;
    if (root !== undefined && root !== "") this.rootPrefix = root.endsWith("/") ? root : `${root}/`;
  }

  /** Adding a path again with the same text returns the id it already has. */
  addFile(path: string, text: string): FileId {
    const known = this.byPath.get(path);
    if (known !== undefined) {
      if (this.files.get(known).text !== text) throw new CompilerBug(`${path} was added twice with different text`);
      return known;
    }
    const id = this.files.pushWith((id) => ({ id, path, text, lineStarts: computeLineStarts(text) }));
    this.byPath.set(path, id);
    return id;
  }

  file(id: FileId): SourceFile {
    return this.files.get(id);
  }

  fileByPath(path: string): FileId | undefined {
    return this.byPath.get(path);
  }

  displayPath(id: FileId): string {
    const { path } = this.files.get(id);
    return this.rootPrefix !== undefined && path.startsWith(this.rootPrefix) ? path.slice(this.rootPrefix.length) : path;
  }

  /** The source text a span covers. */
  text(span: Span): string {
    return this.fileOf(span).text.slice(span.start, span.end);
  }

  position(id: FileId, offset: number): LineColumn {
    const file = this.files.get(id);
    assert(offset >= 0 && offset <= file.text.length, `offset ${offset} is outside ${file.path}`);
    const index = lineIndexAt(file, offset);
    return { line: index + 1, column: offset - lineStart(file, index) + 1 };
  }

  /** Position of the start of the span. */
  lineColumn(span: Span): LineColumn {
    return this.position(span.file, span.start);
  }

  /** "path:line:column" of the start of the span. */
  format(span: Span): string {
    if (Span.isNone(span)) return "<unknown>";
    const { line, column } = this.lineColumn(span);
    return `${this.displayPath(span.file)}:${line}:${column}`;
  }

  /**
   * The lines of the span with an underline below each, without a trailing newline.
   * Blank lines of a longer span are not underlined. A span that is empty or covers only
   * blanks is marked by one character at its start. NO_SPAN gives "".
   */
  codeFrame(span: Span, options: CodeFrameOptions = {}): string {
    if (Span.isNone(span)) return "";
    const { context = 1, marker = "^" } = options;
    const file = this.fileOf(span);
    const first = lineIndexAt(file, span.start);
    // The end is exclusive: a span that ends after a line break does not mark the next line.
    const last = lineIndexAt(file, Math.max(span.start, span.end - 1));
    const blank = file.text.slice(span.start, span.end).trim() === "";
    const from = Math.max(0, first - context);
    const to = Math.min(file.lineStarts.length - 1, last + context);
    const gutter = String(to + 1).length;
    const elideFrom = last - first + 1 > MAX_MARKED_LINES ? first + MAX_MARKED_LINES - 2 : last;

    const out: string[] = [];
    for (let index = from; index <= to; index++) {
      if (index === elideFrom && index < last) {
        out.push("...");
        index = last;
      }
      const text = lineText(file, index);
      out.push(`${String(index + 1).padStart(gutter)} | ${text.replaceAll("\t", TAB)}`.trimEnd());
      if (index < first || index > last) continue;
      const underline = underlineOf(text, span, lineStart(file, index), marker, index === first && (blank || first === last));
      if (underline !== undefined) out.push(`${" ".repeat(gutter)} | ${underline}`);
    }
    return out.join("\n");
  }

  private fileOf(span: Span): SourceFile {
    const file = this.files.get(span.file);
    assert(
      span.start >= 0 && span.start <= span.end && span.end <= file.text.length,
      `span ${span.start}..${span.end} is outside ${file.path}`,
    );
    return file;
  }
}

/** The underline of one line, or undefined when the span covers only blanks of it and `required` is false. */
function underlineOf(
  text: string,
  span: Span,
  offset: number,
  marker: string,
  required: boolean,
): string | undefined {
  const indent = text.length - text.trimStart().length;
  // A later line of a multi-line span is marked from its first non-blank character.
  const from = span.start >= offset ? Math.min(span.start - offset, text.length) : indent;
  const to = Math.min(span.end - offset, text.length);
  if (to <= from && !required) return undefined;
  const width = Math.max(1, displayWidth(text.slice(from, to)));
  return " ".repeat(displayWidth(text.slice(0, from))) + marker.repeat(width);
}

/** Line breaks are those of the TypeScript scanner: CR, LF, CRLF, U+2028, U+2029. */
function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!isLineBreak(c)) continue;
    if (c === 0x0d && text.charCodeAt(i + 1) === 0x0a) i++;
    starts.push(i + 1);
  }
  return starts;
}

function isLineBreak(c: number): boolean {
  return c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029;
}

function lineStart(file: SourceFile, index: number): number {
  const start = file.lineStarts[index];
  assert(start !== undefined, `line index ${index} is outside ${file.path}`);
  return start;
}

/** Index of the last line that starts at or before the offset. */
function lineIndexAt(file: SourceFile, offset: number): number {
  let low = 0;
  let high = file.lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStart(file, mid) <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** The line without its line break. */
function lineText(file: SourceFile, index: number): string {
  const start = lineStart(file, index);
  let end = index + 1 < file.lineStarts.length ? lineStart(file, index + 1) : file.text.length;
  while (end > start && isLineBreak(file.text.charCodeAt(end - 1))) end--;
  return file.text.slice(start, end);
}

/** Combining marks, joiners and variation selectors occupy no column of their own. */
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

/**
 * Terminal columns of a string: tabs as expanded by codeFrame, East Asian wide characters
 * as two, combining characters as none.
 */
function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const c = char.codePointAt(0) ?? 0;
    if (c === 0x09) width += TAB.length;
    else if (!ZERO_WIDTH.test(char)) width += isWide(c) ? 2 : 1;
  }
  return width;
}

function isWide(c: number): boolean {
  return (
    (c >= 0x1100 && c <= 0x115f) || // Hangul Jamo
    (c >= 0x2e80 && c <= 0xa4cf) || // CJK radicals, punctuation, kana, ideographs, Yi
    (c >= 0xac00 && c <= 0xd7a3) || // Hangul syllables
    (c >= 0xf900 && c <= 0xfaff) || // CJK compatibility ideographs
    (c >= 0xfe30 && c <= 0xfe6f) || // CJK compatibility forms
    (c >= 0xff00 && c <= 0xff60) || // fullwidth forms
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) || // emoji
    (c >= 0x20000 && c <= 0x3fffd) // supplementary ideographs
  );
}
