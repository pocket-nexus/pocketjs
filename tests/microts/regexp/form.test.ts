// The form rule on the patterns it was designed for: what programs write every day, and the
// ones that take polynomial or exponential time.

import { expect, test } from "bun:test";
import { findAmbiguity } from "../../../microts/compiler/regexp/ambiguity.ts";
import { ambiguityIssue, DEFAULT_MAX_RETRIES } from "../../../microts/compiler/regexp/form.ts";
import { decidedBy, formOf, patternOf } from "./patterns.ts";

const NO_GROUPS: ReadonlySet<number> = new Set();

const DIRECT: Readonly<Record<string, RegExp>> = {
  trim: /^\s+|\s+$/g,
  quoted: /"(?:[^"\\]|\\.)*"/g,
  quotedWithGroup: /"([^"\\]*(?:\\.[^"\\]*)*)"/g,
  bold: /\*\*(.+?)\*\*/g,
  link: /\[([^\]]+)\]\(([^)]+)\)/g,
  float: /^[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?$/,
  decimal: /^-?\d+(?:\.\d+)?$/,
  date: /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/,
  keyValue: /^\s*(\w+)\s*=\s*(.*?)\s*$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  url: /^(https?):\/\/([^\/:]+)(?::(\d+))?(\/.*)?$/,
  slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  identifier: /^[A-Za-z_$][\w$]*$/,
  path: /^(.*)\/([^/]*)$/,
  extension: /\.([^.]+)$/,
  token: /\s*(?:(\d+)|(\w+)|(.))/g,
  tokens: /(\/\/.*$)|("(?:\\.|[^"\\])*")|(\b(?:if|else|for)\b)|([A-Za-z_]\w*)/gm,
  blockComment: /\/\*[\s\S]*?\*\//g,
  tag: /<\/?([a-z][a-z0-9]*)\b[^>]*>/gi,
  camel: /([a-z])([A-Z])/g,
  ansi: /\x1b\[[0-9;]*m/g,
  color: /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i,
  newline: /\r?\n|\r/g,
  words: /\b\w+\b/g,
  template: /\{\{\s*(\w+)\s*\}\}/g,
  wrap: /(.{1,40})(?:\s+|$)/g,
  nmea: /^\$(\w{5}),(.*)\*([0-9A-F]{2})$/,
  modem: /^\+CREG: (\d),(\d)(?:,"([^"]*)","([^"]*)")?$/,
};

/** With the part that decides. */
const TABLE: readonly (readonly [literal: RegExp, part: string])[] = [
  [/\B(?=(\d{3})+(?!\d))/g, "(\\d{3})+"],
  [/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/, "\\w+"],
  [/(?:^|,)(?:"([^"]*(?:""[^"]*)*)"|([^",]*))/g, '(?:""[^"]*)*'],
  [/(\*|_)(.*?)\1/g, "\\1"],
  [/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/, "25[0-5]|2[0-4]\\d|1?\\d?\\d"],
  [/^([01]?\d|2[0-3]):([0-5]\d)$/, "[01]?"],
  [/(?<=\$)\d+(?:\.\d+)?/, "(?<=\\$)"],
  [/^home\/(?:\w+\/)*(\w+)\/set$/, "(?:\\w+\\/)*"],
  [/^(?:\w+\s*,\s*)*\w+$/, "(?:\\w+\\s*,\\s*)*"],
];

test.each(Object.entries(DIRECT))("%s is direct", (_, literal) => {
  expect(decidedBy(literal)[0]).toBe("direct");
});

test.each(TABLE)("%p is a table because of %s", (literal, part) => {
  expect(decidedBy(literal)).toEqual(["table", part]);
});

test("a group that nothing reads does not force a table", () => {
  const thousands = /\B(?=(\d{3})+(?!\d))/g;
  expect(decidedBy(thousands, { groups: new Set([1]) })[0]).toBe("table");
  expect(decidedBy(thousands, { groups: NO_GROUPS })[0]).toBe("direct");
});

// Time. `degree`: on a text that fails, the steps grow as the length to this power. `counted`:
// the function counts its retries against the limit.
test.each([
  [/.*a.*b.*c.*d/, 5, true, ".*"],
  [/^.*a.*b/, 2, true, ".*"],
  [/^\s*(\w+)\s*=\s*(.*?)\s*$/, 3, true, "\\s*"],
  [/\/\*[\s\S]*?\*\//, 2, true, "[\\s\\S]*?"],
  [/^(.*)\//, 1, false, ".*"],
  [/^(.*)\/([^/]*)$/, 2, false, ".*"],
  [/\s+$/, 2, false, ""],
  [/(?:\s|\u00a0)+$/, 2, false, ""],
  [/^\d+$/, 1, false, ""],
  [/^\d{4}$/, 0, false, ""],
] as const)("%p is direct with degree %p, counted %p", (literal, degree, counted, part) => {
  const form = formOf(patternOf(literal));
  if (form.kind !== "direct") throw new Error(form.kind);
  expect([form.cost.degree, form.cost.counted]).toEqual([degree, counted]);
  expect(decidedBy(literal)).toEqual(["direct", part]);
});

// A detector that looks at one of these only through the outer repetition, without
// lookarounds, or without bounded repetitions misses the second half of the list.
test.each([
  [/(a+)+$/, "(a+)+"],
  [/(?:\r\n|\s)+$/, "(?:\\r\\n|\\s)+"],
  [/^(?:ab|a|b)*$/, "(?:ab|a|b)*"],
  [/(?:\w+\s?)*$/, "(?:\\w+\\s?)*"],
  [/(x+x+)+y/, "(x+x+)+"],
  [/("[^"]*"|[^,])*,/, '("[^"]*"|[^,])*'],
  [/^(([a-z])+.)+[A-Z]([a-z])+$/, "(([a-z])+.)+"],
  [/(?:\d+,?)+$/, "(?:\\d+,?)+"],
  [/(?:a{2,5})*b/, "(?:a{2,5})*"],
  // Each comma can be reached without `a` and without `b`.
  [/^(?:(?:a?|b?),)*$/, "(?:(?:a?|b?),)*"],
  [/^(?:(?:a?){2}b)*$/, "(?:(?:a?){2}b)*"],
  [/^(?!(?:\w+\s?)*$)/, "(?:\\w+\\s?)*"],
  [/^(?=(?:a+)+$)a/, "(?:a+)+"],
  [/^(?:a?){24}b/, "(?:a?){24}"],
] as const)("%p takes exponential time and is a table with a warning", (literal, part) => {
  const form = formOf(patternOf(literal));
  if (form.kind !== "table" || form.ambiguity.kind !== "exponential") throw new Error(`${form.kind} without the warning`);
  const issue = ambiguityIssue(form.ambiguity);
  expect(issue).toMatchObject({ code: "MT2508", severity: "warning" });
  expect(literal.source.slice(issue?.range.start, issue?.range.end)).toBe(part);
});

test.each([
  [/(?:[a-z]+\.)+com/], [/a*a*b/], [/^(?:[A-Za-z0-9+/]{4})*$/], [/(?:a|b)*c/], [/(?:a?){4}b/], [/^(?:\w+\s*,\s*)*\w+$/], [/(a+)\1/], [/(?:a{1,3}b)*c/], [/(?:"[^"]*"|[^",])*,/],
  // Nothing after the repetition can fail, so no other way is tried.
  [/(?:a+)+/], [/(?=(?:a+)+)a/],
] as const)("%p has no exponential time", (literal) => {
  expect(findAmbiguity(patternOf(literal).resolved.root, DEFAULT_MAX_RETRIES)).toEqual({ kind: "none" });
});

test("a repetition that is too large for the test is named", () => {
  const { root } = patternOf("^(?:a{3}b{4}[a-z]{500}c)*$").resolved;
  expect(findAmbiguity(root, 2 ** 600)).toMatchObject({ kind: "unknown" });
});

test("the option for tables", () => {
  const pattern = patternOf(/^\d+$/);
  expect(formOf(pattern).kind).toBe("direct");
  expect(formOf(pattern, { form: "table" })).toMatchObject({ kind: "table", ambiguity: { kind: "none" }, table: { features: [] } });
});

test("a table without room for its positions is refused", () => {
  const groups = (count: number): RegExp => new RegExp(`${"(a)?".repeat(count)}(?<=a)b`);
  expect(formOf(patternOf(groups(140)))).toMatchObject({ kind: "refused", issue: { code: "MT2503" } });
  expect(formOf(patternOf(groups(120))).kind).toBe("table");
  // The groups count only when they are read.
  expect(formOf(patternOf(groups(140)), { groups: NO_GROUPS }).kind).toBe("table");
});
