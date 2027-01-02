// The report `--emit regexp`: for each pattern its form and the part that decided it, what the
// form costs, and what the program keeps of its matches.

import { unreachable } from "../support/assert.ts";
import type { SourceMap, Span } from "../support/span.ts";
import { Writer } from "../support/writer.ts";
import type { AdmittedPattern } from "./admit.ts";
import { type FormOptions, type FormReason, type FormResult, chooseForm } from "./form.ts";
import type { TextRange } from "./syntax.ts";
import { type Feature, FEATURES } from "./table.ts";
import { needsOf, type RegExpNeeds, type RegExpUse, type RegExpUseKind } from "./uses.ts";

/** One pattern of the program with everything that is done to it. */
export interface PatternEntry {
  readonly pattern: AdmittedPattern;
  /** The literal, or the call that builds the pattern. */
  readonly span: Span;
  readonly uses: readonly RegExpUse[];
  /** Matches that carry a copy of their text, each with its reason; found by the lowering. */
  readonly ownedMatches: readonly OwnedMatch[];
}

export interface OwnedMatch {
  readonly span: Span;
  readonly reason: string;
}

export type ReportOptions = Pick<FormOptions, "form" | "maxRetries">;

export interface PatternReport {
  readonly span: Span;
  /** The pattern as a literal; a hole is shown as `${…}`. */
  readonly literal: string;
  readonly form: FormResult["kind"];
  readonly reason: FormReason;
  /** The text of the part that decided. */
  readonly decidedBy: string | undefined;
  /** Of a direct form. */
  readonly direct?: {
    /** Loops around the rest of the pattern. */
    readonly retryLoops: number;
    /** Whether the function counts retries against the limit. */
    readonly counted: boolean;
    /** The steps grow at most as the text length to this power. */
    readonly degree: number;
  };
  /** Of a table form. */
  readonly table?: {
    readonly bytes: number;
    readonly features: readonly Feature[];
    /** The repetition with more ways to match one text than the limit of retries. */
    readonly ambiguous: string | undefined;
    /** The repetition that is too large for the test. */
    readonly notTested: string | undefined;
  };
  /** The groups whose positions are kept, of `groupCount`. */
  readonly groups: readonly number[];
  readonly groupCount: number;
  readonly result: RegExpNeeds["result"];
  /** The use for which `lastIndex` exists. */
  readonly state: RegExpUseKind | undefined;
  readonly ownedMatches: readonly OwnedMatch[];
}

export interface RegExpReport {
  readonly patterns: readonly PatternReport[];
  /** The parts of the shared machine that the program links; undefined when no pattern needs it. */
  readonly machine: { readonly tables: number; readonly tableBytes: number; readonly features: readonly Feature[] } | undefined;
  /** The Unicode version of the tables of classes and of the flag i. */
  readonly unicodeVersion: string;
}

export function reportRegExps(entries: readonly PatternEntry[], options: ReportOptions, unicodeVersion: string): RegExpReport {
  const patterns = entries.map((entry) => reportPattern(entry, options));
  const tables = patterns.flatMap(({ table }) => (table === undefined ? [] : [table]));
  const machine = {
    tables: tables.length,
    tableBytes: tables.reduce((total, { bytes }) => total + bytes, 0),
    features: FEATURES.filter((feature) => tables.some(({ features }) => features.includes(feature))),
  };
  return { patterns, machine: tables.length === 0 ? undefined : machine, unicodeVersion };
}

function reportPattern({ pattern, span, uses, ownedMatches }: PatternEntry, options: ReportOptions): PatternReport {
  const { resolved, flags } = pattern;
  const { syntax } = resolved;
  const needs = needsOf(syntax.flags, syntax.groups.length, uses);
  const form = chooseForm(resolved, { ...options, groups: needs.groups, searches: needs.searches });
  const reason: FormReason = form.kind === "refused" ? { text: form.issue.message } : form.reason;
  const part = (range: TextRange): string => textOf(pattern, range);
  const common = {
    span,
    literal: `/${part({ start: 0, end: syntax.source.text.length })}/${flags}`,
    form: form.kind,
    reason,
    decidedBy: reason.range === undefined ? undefined : part(reason.range),
    groups: [...needs.groups],
    groupCount: syntax.groups.length,
    result: needs.result,
    state: needs.state?.kind,
    ownedMatches,
  };
  switch (form.kind) {
    case "direct": {
      const { retries, counted, degree } = form.cost;
      return { ...common, direct: { retryLoops: retries.length, counted, degree } };
    }
    case "table": {
      const { table, ambiguity } = form;
      return {
        ...common,
        table: {
          bytes: table.bytes.length,
          features: table.features,
          ambiguous: ambiguity.kind === "exponential" ? part(ambiguity.node) : undefined,
          notTested: ambiguity.kind === "unknown" ? part(ambiguity.node) : undefined,
        },
      };
    }
    case "refused":
      return common;
    default:
      return unreachable(form, "form");
  }
}

/** A part of the pattern text on one line, with its holes. */
function textOf(pattern: AdmittedPattern, { start, end }: TextRange): string {
  const { text, holes } = pattern.resolved.syntax.source;
  let out = "";
  for (let at = start; at <= end; at++) {
    for (const hole of holes) if (hole.at === at && (at < end || start === end || end === text.length)) out += "${…}";
    if (at < end) out += visible(text.charAt(at));
  }
  return out;
}

function visible(unit: string): string {
  const code = unit.charCodeAt(0);
  return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ? `\\u${code.toString(16).padStart(4, "0")}` : unit;
}

/** One paragraph for each pattern, and the total of the tables. */
export function printRegExpReport(report: RegExpReport, sources: SourceMap): string {
  const out = new Writer();
  for (const pattern of report.patterns) {
    out.line(`${sources.format(pattern.span)}  ${pattern.literal}`);
    out.block(() => {
      out.line(`form: ${pattern.form}; ${pattern.reason.text}${pattern.decidedBy === undefined ? "" : `: ${pattern.decidedBy}`}`);
      const { direct, table } = pattern;
      if (direct !== undefined) {
        const loops = direct.retryLoops === 0 ? "no retry loop" : `${direct.retryLoops} retry ${direct.retryLoops === 1 ? "loop" : "loops"}, ${direct.counted ? "counted" : "not counted"}`;
        out.line(`time: ${growth(direct.degree)}; ${loops}`);
      }
      if (table !== undefined) {
        out.line(`table: ${table.bytes} bytes; features: ${table.features.length === 0 ? "none" : table.features.join(", ")}`);
        if (table.ambiguous !== undefined) out.line(`warning: ${table.ambiguous} can match one text in more ways than the limit of retries`);
        if (table.notTested !== undefined) out.line(`warning: ${table.notTested} is too large for the ambiguity test`);
      }
      out.line(`result: ${pattern.result}; groups kept: ${pattern.groups.length === 0 ? "none" : pattern.groups.join(", ")} of ${pattern.groupCount}`);
      if (pattern.state !== undefined) out.line(`state: lastIndex, for ${pattern.state}`);
      for (const { span, reason } of pattern.ownedMatches) out.line(`owned match at ${sources.format(span)}: ${reason}`);
    });
  }
  const { machine } = report;
  const count = report.patterns.length;
  out.line(`${count} ${count === 1 ? "pattern" : "patterns"}; Unicode ${report.unicodeVersion}`);
  if (machine === undefined) out.line("no table machine");
  else out.line(`table machine: ${machine.tables} ${machine.tables === 1 ? "table" : "tables"}, ${machine.tableBytes} bytes; features: ${machine.features.length === 0 ? "none" : machine.features.join(", ")}`);
  return out.toString();
}

function growth(degree: number): string {
  if (degree === 0) return "constant";
  return degree === 1 ? "linear in the text" : `text length to the power ${degree}`;
}
