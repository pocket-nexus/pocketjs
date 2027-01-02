// The report: its data, and the text that is printed.

import { expect, test } from "bun:test";
import { admitPattern } from "../../../microts/compiler/regexp/admit.ts";
import { type PatternEntry, printRegExpReport, reportRegExps } from "../../../microts/compiler/regexp/report.ts";
import type { RegExpUse } from "../../../microts/compiler/regexp/uses.ts";
import { SourceMap } from "../../../microts/compiler/support/span.ts";
import { tables } from "./differential.ts";
import { admitted, patternOf, pieces } from "./patterns.ts";

const sources = new SourceMap({ root: "/p" });
const file = sources.addFile("/p/main.ts", "line one\nline two\n");
const at = (start: number): PatternEntry["span"] => ({ file, start, end: start + 3 });

function entry(pattern: PatternEntry["pattern"], start: number, uses: readonly RegExpUse[], ownedMatches: PatternEntry["ownedMatches"] = []): PatternEntry {
  return { pattern, span: at(start), uses, ownedMatches };
}

const ENTRIES: readonly PatternEntry[] = [
  entry(patternOf(/^(\d+)-(\d+)$/), 0, [{ kind: "exec", reads: { groups: [1], whole: false } }], [{ span: at(5), reason: "stored in a field" }]),
  entry(patternOf(/.*a.*b/g), 2, [{ kind: "test" }]),
  entry(patternOf(/(\*|_)(.*?)\1/), 9, [{ kind: "match", reads: { groups: [2], whole: true } }]),
  entry(patternOf(/^(?:\w+\s?)*$/), 11, [{ kind: "test" }]),
  entry(admitted(admitPattern(pieces("^", { kind: "escaped" }, "\n"), "i", tables)), 13, [{ kind: "test" }]),
];

const PRINTED: readonly string[] = [
  'main.ts:1:1  /^(\\d+)-(\\d+)$/',
  '    form: direct; each choice is decided by the next character',
  '    time: linear in the text; no retry loop',
  '    result: test; groups kept: 1 of 2',
  '    owned match at main.ts:1:6: stored in a field',
  'main.ts:1:3  /.*a.*b/g',
  '    form: direct; the repetition gives iterations of one width back; 2 such loops: .*',
  '    time: text length to the power 3; 2 retry loops, counted',
  '    result: span; groups kept: none of 0',
  '    state: lastIndex, for test',
  'main.ts:2:1  /(\\*|_)(.*?)\\1/',
  '    form: table; a reference compares with text that the match has read: \\1',
  '    table: 38 bytes; features: groups, lazy, references',
  '    result: span; groups kept: 2 of 2',
  'main.ts:2:3  /^(?:\\w+\\s?)*$/',
  '    form: table; this repetition and what follows it can start with one character, inside a part that is entered again: \\w+',
  '    table: 34 bytes; features: giveBack',
  '    warning: (?:\\w+\\s?)* can match one text in more ways than the limit of retries',
  '    result: test; groups kept: none of 0',
  'main.ts:2:5  /^${…}\\u000a/i',
  '    form: table; run-time text is part of the pattern: ${…}',
  '    table: 9 bytes; features: references, caseTables',
  '    result: test; groups kept: none of 0',
  '5 patterns; Unicode 17.0',
  'table machine: 3 tables, 81 bytes; features: groups, giveBack, lazy, references, caseTables',
];

test("the printed report", () => {
  const report = reportRegExps(ENTRIES, {}, "17.0");
  expect(printRegExpReport(report, sources).split("\n")).toEqual([...PRINTED, ""]);
});

test("the machine has the features of all tables", () => {
  const { patterns, machine } = reportRegExps(ENTRIES, {}, "17.0");
  expect(patterns.map((pattern) => pattern.form)).toEqual(["direct", "direct", "table", "table", "table"]);
  expect(machine?.features).toEqual(["groups", "giveBack", "lazy", "references", "caseTables"]);
  expect(machine?.tableBytes).toBe(patterns.reduce((total, { table }) => total + (table?.bytes ?? 0), 0));
  expect(reportRegExps(ENTRIES.slice(0, 2), {}, "17.0").machine).toBeUndefined();
  expect(reportRegExps(ENTRIES.slice(0, 2), { form: "table" }, "17.0").machine?.tables).toBe(2);
});
