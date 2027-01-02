import type { DiagCode } from "./codes.ts";
import { Span } from "./span.ts";
import type { LineColumn, SourceMap } from "./span.ts";

export type Severity = "error" | "warning";

export interface DiagnosticLabel {
  readonly span: Span;
  readonly message: string;
}

export interface Diagnostic {
  readonly code: DiagCode;
  readonly severity: Severity;
  /** One sentence. Types are printed in source form, IR is not. */
  readonly message: string;
  readonly primary: Span;
  readonly labels: readonly DiagnosticLabel[];
  readonly notes: readonly string[];
  /** A concrete rewrite the author can apply. */
  readonly help?: string;
}

export interface DiagnosticExtra {
  readonly labels?: readonly DiagnosticLabel[];
  readonly notes?: readonly string[];
  readonly help?: string;
}

/** Accumulates the diagnostics of one session. */
export class Diagnostics {
  private readonly items: Diagnostic[] = [];
  private errors = 0;

  get count(): number {
    return this.items.length;
  }

  get errorCount(): number {
    return this.errors;
  }

  get hasErrors(): boolean {
    return this.errors > 0;
  }

  error(code: DiagCode, span: Span, message: string, extra?: DiagnosticExtra): void {
    this.report("error", code, span, message, extra);
  }

  warning(code: DiagCode, span: Span, message: string, extra?: DiagnosticExtra): void {
    this.report("warning", code, span, message, extra);
  }

  report(severity: Severity, code: DiagCode, span: Span, message: string, extra: DiagnosticExtra = {}): void {
    this.items.push({
      code,
      severity,
      message,
      primary: span,
      labels: extra.labels ?? [],
      notes: extra.notes ?? [],
      ...(extra.help !== undefined ? { help: extra.help } : {}),
    });
    if (severity === "error") this.errors++;
  }

  /** In report order. */
  all(): readonly Diagnostic[] {
    return this.items;
  }

  /**
   * By file, offset and code; report order decides the rest. Diagnostics without a
   * location come first.
   */
  sorted(): Diagnostic[] {
    return [...this.items].sort(compareDiagnostics);
  }
}

export function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  return (
    a.primary.file - b.primary.file ||
    a.primary.start - b.primary.start ||
    a.primary.end - b.primary.end ||
    compareStrings(a.code, b.code)
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface RenderOptions {
  /** ANSI colours on the severity of the header line. Default false. */
  readonly color?: boolean;
}

/** Header, code frame, labels with their frames, notes, help. No trailing newline. */
export function renderDiagnostic(d: Diagnostic, sources: SourceMap, options: RenderOptions = {}): string {
  const tag = `${d.severity}[${d.code}]`;
  const shown = options.color === true ? `\x1b[1;${d.severity === "error" ? 31 : 33}m${tag}\x1b[0m` : tag;
  const out = [`${locationPrefix(d.primary, sources)}${shown}: ${d.message}`];
  pushFrame(out, d.primary, sources, "^");
  for (const label of d.labels) {
    out.push(`${locationPrefix(label.span, sources)}${label.message}`);
    pushFrame(out, label.span, sources, "-");
  }
  for (const note of d.notes) out.push(`note: ${note}`);
  if (d.help !== undefined) out.push(`help: ${d.help}`);
  return out.join("\n");
}

function locationPrefix(span: Span, sources: SourceMap): string {
  return Span.isNone(span) ? "" : `${sources.format(span)}: `;
}

function pushFrame(out: string[], span: Span, sources: SourceMap, marker: string): void {
  if (!Span.isNone(span)) out.push(sources.codeFrame(span, { marker }));
}

export interface LocationJson {
  readonly path: string;
  readonly start: LineColumn & { readonly offset: number };
  readonly end: LineColumn & { readonly offset: number };
}

export interface DiagnosticJson {
  readonly code: DiagCode;
  readonly severity: Severity;
  readonly message: string;
  /** null for a diagnostic without a source location. */
  readonly location: LocationJson | null;
  readonly labels: readonly { readonly location: LocationJson | null; readonly message: string }[];
  readonly notes: readonly string[];
  readonly help?: string;
}

/** A plain serialisable object with spans resolved to paths and positions. */
export function toJson(d: Diagnostic, sources: SourceMap): DiagnosticJson {
  return {
    code: d.code,
    severity: d.severity,
    message: d.message,
    location: locationJson(d.primary, sources),
    labels: d.labels.map((l) => ({ location: locationJson(l.span, sources), message: l.message })),
    notes: [...d.notes],
    ...(d.help !== undefined ? { help: d.help } : {}),
  };
}

function locationJson(span: Span, sources: SourceMap): LocationJson | null {
  if (Span.isNone(span)) return null;
  return {
    path: sources.displayPath(span.file),
    start: { ...sources.position(span.file, span.start), offset: span.start },
    end: { ...sources.position(span.file, span.end), offset: span.end },
  };
}
