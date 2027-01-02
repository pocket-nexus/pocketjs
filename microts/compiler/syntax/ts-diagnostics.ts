import ts from "typescript";
import type { DiagCode } from "../support/codes.ts";
import type { DiagnosticLabel, Diagnostics } from "../support/diag.ts";
import { NO_SPAN, Span, type FileId } from "../support/span.ts";

/** Reports one TypeScript diagnostic. Suggestions and messages are dropped. */
export function reportTsDiagnostic(
  diagnostic: ts.Diagnostic,
  code: DiagCode,
  fileId: (file: ts.SourceFile) => FileId,
  diagnostics: Diagnostics,
): void {
  const { category } = diagnostic;
  if (category !== ts.DiagnosticCategory.Error && category !== ts.DiagnosticCategory.Warning) return;
  const severity = category === ts.DiagnosticCategory.Error ? "error" : "warning";

  const [message, ...notes] = flatten(diagnostic.messageText);
  const labels: DiagnosticLabel[] = [];
  for (const related of diagnostic.relatedInformation ?? []) {
    const [text, ...rest] = flatten(related.messageText);
    if (related.file === undefined) notes.push(text, ...rest);
    else labels.push({ span: spanOfDiagnostic(related, fileId), message: [text, ...rest].join(" ") });
  }
  diagnostics.report(severity, code, spanOfDiagnostic(diagnostic, fileId), `${message} (TS${diagnostic.code})`, {
    labels,
    notes,
  });
}

function spanOfDiagnostic(
  item: ts.DiagnosticRelatedInformation,
  fileId: (file: ts.SourceFile) => FileId,
): Span {
  if (item.file === undefined || item.start === undefined) return NO_SPAN;
  const end = Math.min(item.start + (item.length ?? 0), item.file.text.length);
  return Span.of(fileId(item.file), Math.min(item.start, end), end);
}

/** The head of a message chain, then its explanations in depth-first order. */
function flatten(message: string | ts.DiagnosticMessageChain): [string, ...string[]] {
  if (typeof message === "string") return [message];
  return [message.messageText, ...(message.next ?? []).flatMap(flatten)];
}
