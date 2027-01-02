// Findings about a pattern. Their positions are offsets in the pattern text, because the same
// text can come from a literal, from a string or from the pieces of a template; `reportIssues`
// turns them into diagnostics with the mapping the caller has.

import type { DiagCode } from "../support/codes.ts";
import type { Diagnostics, Severity } from "../support/diag.ts";
import type { Span } from "../support/span.ts";
import type { TextRange } from "./syntax.ts";

export interface PatternIssue {
  readonly code: DiagCode;
  readonly severity: Severity;
  readonly range: TextRange;
  /** The text in which `range` counts. Default `pattern`. */
  readonly part?: "pattern" | "flags";
  readonly message: string;
  readonly help?: string;
  readonly notes?: readonly string[];
}

export function reportIssues(
  diagnostics: Diagnostics,
  issues: readonly PatternIssue[],
  locate: (range: TextRange, part: "pattern" | "flags") => Span,
): void {
  for (const issue of issues) {
    diagnostics.report(issue.severity, issue.code, locate(issue.range, issue.part ?? "pattern"), issue.message, {
      ...(issue.help !== undefined ? { help: issue.help } : {}),
      ...(issue.notes !== undefined ? { notes: issue.notes } : {}),
    });
  }
}
