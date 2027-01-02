// Patterns by their text, for tests that look at one of them.

import { type AdmittedPattern, type Admission, admitPattern, type PatternPiece } from "../../../microts/compiler/regexp/admit.ts";
import { chooseForm, type FormOptions, type FormResult } from "../../../microts/compiler/regexp/form.ts";
import type { PatternIssue } from "../../../microts/compiler/regexp/issues.ts";
import { tables } from "./differential.ts";

/** A literal as the program writes it. */
export function admitLiteral(literal: RegExp | string, flags = ""): Admission {
  const [text, used] = typeof literal === "string" ? [literal, flags] : [literal.source, literal.flags];
  return admitPattern([{ kind: "text", text }], used, tables);
}

export function admitted(admission: Admission): AdmittedPattern {
  if (admission.kind === "pattern") return admission;
  throw new Error(admission.issues.map((issue) => `${issue.code} ${issue.message}`).join("\n"));
}

export function patternOf(literal: RegExp | string, flags = ""): AdmittedPattern {
  return admitted(admitLiteral(literal, flags));
}

export function issuesOf(admission: Admission): readonly PatternIssue[] {
  return admission.kind === "refused" ? admission.issues : [];
}

/** The form when the program reads every group, or the groups given. */
export function formOf(pattern: AdmittedPattern, options: Partial<FormOptions> = {}): FormResult {
  return chooseForm(pattern.resolved, { groups: new Set(pattern.facts.groups.map((group) => group.index)), searches: !pattern.flags.includes("y"), ...options });
}

/** Pieces from a template: a string is constant text. */
export function pieces(...parts: readonly (string | { readonly kind: "escaped" | "computed" })[]): readonly PatternPiece[] {
  return parts.map((part) => (typeof part === "string" ? { kind: "text", text: part } : part));
}

/** The form, and the text of the part that decided. */
export function decidedBy(literal: RegExp, options: Partial<FormOptions> = {}): readonly [kind: string, part: string] {
  const form = formOf(patternOf(literal), options);
  if (form.kind === "refused") return ["refused", form.issue.message];
  const { range } = form.reason;
  return [form.kind, range === undefined ? "" : literal.source.slice(range.start, range.end)];
}
