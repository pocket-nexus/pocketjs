// Expected-diagnostic markers in the source of a negative test:
//
//   let a: any;            // @error MT1031
//   let b: any = f(1.5);   // @error MT1031 "has no native" @warning MT1010
//   // @error-next-line MT1031
//
// A marker starts a comment. `/* */` and `<!-- -->` are accepted next to `//`, because JSX
// children and Vue templates have no line comments. A line may have several such comments.

import { CODES } from "../support/codes.ts";
import type { DiagCode } from "../support/codes.ts";
import { renderDiagnostic } from "../support/diag.ts";
import type { Diagnostic, Severity } from "../support/diag.ts";
import { Span } from "../support/span.ts";
import type { FileId, SourceMap } from "../support/span.ts";

export interface ExpectedDiag {
  readonly severity: Severity;
  readonly code: DiagCode;
  /** 1-based line at which the primary span of the diagnostic starts. */
  readonly line: number;
  /** Text the message contains. */
  readonly message?: string;
  /** 1-based line of the marker. */
  readonly markerLine: number;
}

export interface DiagComparison {
  readonly ok: boolean;
  readonly missing: readonly ExpectedDiag[];
  readonly unexpected: readonly Diagnostic[];
  /** "" when ok. */
  readonly report: string;
}

const MARKER_START = /(?:\/\/|\/\*+|<!--)\s*(?=@(?:error|warning))/;
const MARKER = /^@([a-z-]+)\s+(\w+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*/;
const COMMENT_END = /^(?:$|\*\/|-->)/;

/** Throws on a malformed marker or an unregistered code: such a marker could never match. */
export function parseMarkers(text: string): ExpectedDiag[] {
  const expected: ExpectedDiag[] = [];
  // The line breaks of SourceMap, so that both count the same lines.
  for (const [index, line] of text.split(/\r\n|[\n\r\u2028\u2029]/).entries()) {
    let rest = line;
    for (let start = MARKER_START.exec(rest); start !== null; start = MARKER_START.exec(rest)) {
      rest = parseComment(rest.slice(start.index + start[0].length), index + 1, expected);
    }
  }
  return expected;
}

/** Adds the markers at the start of `text` and returns the text from the end of their comment. */
function parseComment(text: string, markerLine: number, expected: ExpectedDiag[]): string {
  let rest = text;
  while (!COMMENT_END.test(rest)) {
    const marker = MARKER.exec(rest);
    if (marker === null) throw new Error(`line ${markerLine}: malformed diagnostic marker: ${rest}`);
    const [whole, kind = "", code = "", quoted] = marker;
    const { severity, offset } = markerKind(kind, markerLine);
    if (!isDiagCode(code)) throw new Error(`line ${markerLine}: ${code} is not a registered diagnostic code`);
    expected.push({
      severity,
      code,
      line: markerLine + offset,
      ...(quoted !== undefined ? { message: quoted.replace(/\\(.)/g, "$1") } : {}),
      markerLine,
    });
    // Markers of one line may each have their own `//`.
    rest = rest.slice(whole.length).replace(/^\/\/\s*(?=@)/, "");
  }
  return rest;
}

function markerKind(kind: string, line: number): { readonly severity: Severity; readonly offset: number } {
  switch (kind) {
    case "error":
      return { severity: "error", offset: 0 };
    case "warning":
      return { severity: "warning", offset: 0 };
    case "error-next-line":
      return { severity: "error", offset: 1 };
    case "warning-next-line":
      return { severity: "warning", offset: 1 };
    default:
      throw new Error(`line ${line}: unknown diagnostic marker @${kind}`);
  }
}

function isDiagCode(code: string): code is DiagCode {
  return Object.hasOwn(CODES, code);
}

/**
 * Pairs each marker with one diagnostic of the same severity, code and line whose message
 * contains the text of the marker. Two diagnostics with one code on one line need two
 * markers. A diagnostic of another file or without a location is unexpected.
 */
export function compareDiagnostics(
  expected: readonly ExpectedDiag[],
  actual: readonly Diagnostic[],
  sources: SourceMap,
  file: FileId,
): DiagComparison {
  const matches = (e: ExpectedDiag, d: Diagnostic): boolean =>
    d.severity === e.severity &&
    d.code === e.code &&
    d.primary.file === file &&
    sources.lineColumn(d.primary).line === e.line &&
    (e.message === undefined || d.message.includes(e.message));
  // Diagnostics are paired by index: a list may hold one object twice.
  const candidates = expected.map((e) => actual.flatMap((d, index) => (matches(e, d) ? [index] : [])));
  const markerOf = new Map<number, number>();

  // Maximum bipartite matching: a marker takes a diagnostic from another marker that has an
  // alternative, so a marker without text does not use up the match of one with text.
  const assign = (marker: number, tried: Set<number>): boolean => {
    for (const diagnostic of candidates[marker] ?? []) {
      if (tried.has(diagnostic)) continue;
      tried.add(diagnostic);
      const holder = markerOf.get(diagnostic);
      if (holder !== undefined && !assign(holder, tried)) continue;
      markerOf.set(diagnostic, marker);
      return true;
    }
    return false;
  };
  const missing = expected.filter((_, marker) => !assign(marker, new Set()));
  const unexpected = actual.filter((_, index) => !markerOf.has(index));
  return {
    ok: missing.length === 0 && unexpected.length === 0,
    missing,
    unexpected,
    report: [
      ...missing.map((e) => describeMissing(e, sources, file)),
      ...unexpected.map((d) => `unexpected diagnostic:\n${indent(renderDiagnostic(d, sources))}`),
    ].join("\n\n"),
  };
}

function describeMissing(expected: ExpectedDiag, sources: SourceMap, file: FileId): string {
  const { severity, code, line, message, markerLine } = expected;
  const suffix = message !== undefined ? ` with "${message}" in its message` : "";
  const head = `missing diagnostic:\n  ${sources.displayPath(file)}:${line}: ${severity}[${code}]${suffix}`;
  const start = sources.file(file).lineStarts[markerLine - 1];
  return start === undefined ? head : `${head}\n${indent(sources.codeFrame(Span.of(file, start, start), { context: 0 }))}`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}
