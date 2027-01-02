// The form rule on the patterns it was designed for: what programs write every day, and the
// ones that take polynomial or exponential time.

import { expect, test } from "bun:test";
import { admitPattern } from "../../../microts/compiler/regexp/admit.ts";
import { findAmbiguity } from "../../../microts/compiler/regexp/ambiguity.ts";
import { ambiguityIssue, chooseForm, DEFAULT_MAX_RETRIES, type FormResult } from "../../../microts/compiler/regexp/form.ts";
import { Op } from "../../../microts/compiler/regexp/table-format.ts";
import type { PatternTable } from "../../../microts/compiler/regexp/table.ts";
import { needsOf, type RegExpUse } from "../../../microts/compiler/regexp/uses.ts";
import { caseEquality, guestMatch, shown, tables } from "./differential.ts";
import { admitted, decidedBy, formOf, patternOf } from "./patterns.ts";
import { TableMachine } from "./table-machine.ts";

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
  // Few iterations, and as many ways through each as it has characters, or as an inner count has.
  [/^(\w+[ -]?){1,10}@/, "(\\w+[ -]?){1,10}"],
  [/^(?:(?:\w+\s?){1,8},?){1,8}$/, "(?:\\w+\\s?){1,8}"],
  [/^(?:(?:ab|a|b){1,9};?){1,9}$/, "(?:ab|a|b){1,9}"],
  [/^(?:(?:a?){10}){10}b/, "(?:a?){10}"],
  [/(x)(?:x(?:a|a){1,19}){1,2}b\1/, "(?:a|a){1,19}"],
  [/(x)(?:(?:ab|a|b){1,2},)*;\1/, "(?:(?:ab|a|b){1,2},)*"],
] as const)("%p has more ways than the limit and is a table with a warning", (literal, part) => {
  const form = formOf(patternOf(literal));
  if (form.kind !== "table" || form.ambiguity.kind !== "exponential") throw new Error(`${form.kind} without the warning`);
  const issue = ambiguityIssue(form.ambiguity);
  expect(issue).toMatchObject({ code: "MT2508", severity: "warning" });
  expect(literal.source.slice(issue?.range.start, issue?.range.end)).toBe(part);
});

test.each([
  [/(?:[a-z]+\.)+com/], [/a*a*b/], [/^(?:[A-Za-z0-9+/]{4})*$/], [/(?:a|b)*c/], [/(?:a?){4}b/], [/^(?:\w+\s*,\s*)*\w+$/], [/(a+)\1/], [/(?:a{1,3}b)*c/], [/(?:"[^"]*"|[^",])*,/],
  [/^(\w+[ -]?){1,3}@/], [/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/], [/(x)(?:(?:[a-z0-9-]{1,63}\.){1,8}com)\1/], [/(x)(?:(?:foo|far|fob)-?){1,40}b\1/],
  // `abc` in three iterations is no way through two.
  [/(x)(?:(?:abc|a|b|c){1,2},)*;\1/],
  // What follows the repetition can be empty.
  [/(x)(?:a+)+\1?b?/],
  // Nothing after the repetition can fail, so no other way is tried.
  [/(?:a+)+/], [/(?=(?:a+)+)a/],
] as const)("%p has no warning about time", (literal) => {
  expect(findAmbiguity(patternOf(literal).resolved.root, DEFAULT_MAX_RETRIES)).toEqual({ kind: "none" });
});

// On a machine with the limit, the warned pattern stops on a short text, where the guest answers.
test.each([
  [/^(\w+[ -]?){1,10}@/, "abcdefghijklmnopqrstuvwxyzabcd!"],
  [/^(?:(?:\w+\s?){1,8},?){1,8}$/, "abcdefghijklmnopqrstuvwxyzabcd!"],
  [/^(?:(?:ab|a|b){1,9};?){1,9}$/, `${"ab".repeat(16)}!`],
] as const)("%p reaches the limit of retries", (literal, input) => {
  const form = formOf(patternOf(literal));
  if (form.kind !== "table") throw new Error(form.kind);
  expect(machineFor(form.table).match(input, 0, 0, form.table.groups)).toBe("limit");
  expect(literal.test(input)).toBe(false);
});

const characters = (count: number): string => Array.from({ length: count }, (_, i) => String.fromCharCode(0x4e00 + 2 * i)).join("|");

test("the test for many ways has a bound, and a repetition above it is named", () => {
  const ambiguity = (text: string): string | undefined => {
    const form = formOf(patternOf(text));
    return form.kind === "table" ? form.ambiguity.kind : undefined;
  };
  // The pairs of alternatives.
  expect(ambiguity(`(x)(?:${characters(300)})*\\1`)).toBe("none");
  expect(ambiguity(`(x)(?:${characters(1100)})*\\1`)).toBe("unknown");
  // The copies of a body.
  const nested = (body: string): string => `(x)(?:${"(?:".repeat(6)}${body}${"){19}".repeat(6)}a)*\\1`;
  expect(ambiguity(nested("\\b"))).toBe("none");
  expect(ambiguity(nested("a"))).toBe("unknown");
  // Copies that read nothing.
  expect(ambiguity("(x)(?:(?:[]{60000}){60000}a)*\\1")).toBe("unknown");
  const pattern = patternOf(nested("a"));
  const form = formOf(pattern);
  if (form.kind !== "table") throw new Error(form.kind);
  expect(ambiguityIssue(form.ambiguity)).toMatchObject({ code: "MT2508", severity: "warning", message: expect.stringContaining("too large") });
});

test("the option for tables", () => {
  const pattern = patternOf(/^\d+$/);
  expect(formOf(pattern)).toMatchObject({ kind: "direct", ambiguity: { kind: "none" } });
  expect(formOf(pattern, { form: "table" })).toMatchObject({ kind: "table", ambiguity: { kind: "none" }, table: { features: [] } });
});

function machineFor(table: PatternTable): TableMachine {
  return new TableMachine(table.bytes, { equal: caseEquality(false), maxRetries: DEFAULT_MAX_RETRIES });
}

// The direct form takes each iteration once. A table that came back to its ways would take
// two to the power of the length.
test.each([
  [/^(?:\w|[a-z])+$/, "abc", "!"],
  [/^(?:[a-z]|[a-f0-9])*$/, "abc", "!"],
  [/^(?:a|a){2,}$/, "a", "!"],
  [/(?:[a-f]|\d)*a$/, "a1", "b"],
  [/^(?:[a-f]|\d)*?a$/, "a1", "b"],
  // The iterations have one width, and ways of their own.
  [/^(?:(?:a|[ab])[ab])*?c$/, "ab", "!"],
  [/^(?:(?:a|[ab])[ab]){30}c$/, "ab", "!"],
  [/"(?:[^"\\]|\\.)*"/, '"a\\"', ""],
  [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "a-", "!"],
] as const)("%p as a table does the work of the direct form", (literal, unit, end) => {
  const pattern = patternOf(literal);
  const form = formOf(pattern, { form: "table" });
  if (form.kind !== "table") throw new Error(form.kind);
  expect(formOf(pattern).kind).toBe("direct");
  const machine = machineFor(form.table);
  const at = (count: number): readonly [retries: number, peak: number] => {
    const input = unit.repeat(count) + end;
    const found = machine.match(input, 0, 0, form.table.groups);
    expect(found === "limit" ? found : shown(found)).toBe(guestMatch(literal.source, "", input, 0));
    return [machine.retries, machine.peak];
  };
  const [[retries, peak], [moreRetries, morePeak]] = [at(50), at(100)];
  expect(moreRetries).toBeLessThan(5 * retries + 20);
  expect(morePeak).toBe(peak);
});

test("a use that ignores the flag y makes the matcher search", () => {
  for (const [literal, sticky] of [[/[^;]*,/, /[^;]*,/y], [/.*?,/, /.*?,/y]] as const) {
    const costWith = (pattern: RegExp, uses: readonly RegExpUse[]): readonly [counted: boolean, degree: number] => {
      const { resolved } = patternOf(pattern);
      const form = chooseForm(resolved, needsOf(resolved.syntax.flags, 0, uses));
      if (form.kind !== "direct") throw new Error(form.kind);
      return [form.cost.counted, form.cost.degree];
    };
    expect(costWith(literal, [{ kind: "split" }])).toEqual([true, 2]);
    expect(costWith(sticky, [{ kind: "split" }])).toEqual([true, 2]);
    expect(costWith(sticky, [{ kind: "test" }, { kind: "split" }])).toEqual([true, 2]);
    expect(costWith(sticky, [{ kind: "test" }])).toEqual([false, 1]);
  }
  expect("x1;2;ab,c;d,e".split(/b,|d,/y)).toEqual("x1;2;ab,c;d,e".split(/b,|d,/));
});

test("only the groups that are read or referenced have registers", () => {
  const groups = (count: number): RegExp => new RegExp(`${"(a)?".repeat(count)}(?<=a)b`);
  const registers = (pattern: RegExp, read: readonly number[]): readonly [count: number, groups: readonly number[]] => {
    const form = formOf(patternOf(pattern), { groups: new Set(read) });
    if (form.kind !== "table") throw new Error(form.kind);
    return [form.table.registers, form.table.groups];
  };
  expect(registers(groups(140), [])).toEqual([2, []]);
  expect(registers(groups(140), [1])).toEqual([4, [1]]);
  expect(registers(groups(140), [139, 7])).toEqual([6, [7, 139]]);
  // Group 2 is referenced, and its place is 1.
  expect(registers(/(a)(b)\2(c)/, [3])).toEqual([6, [2, 3]]);
  // An iteration starts with the start and the end of both groups unset.
  const both = formOf(patternOf(/(?:(a)|(b)|c)+\1/));
  if (both.kind !== "table") throw new Error(both.kind);
  const clear = both.table.bytes.indexOf(Op.clear);
  expect([...both.table.bytes.slice(clear, clear + 3)]).toEqual([Op.clear, 2, 5]);
  const form = formOf(patternOf(/(?:(a)|(b)\2|(c))+/), { groups: new Set([3]) });
  if (form.kind !== "table") throw new Error(form.kind);
  const found = machineFor(form.table).match("abbc", 0, 3, form.table.groups);
  expect(found === "limit" ? found : shown(found)).toBe("0..4 - - 3..4");
});

test("a table without room for its positions or texts is refused", () => {
  const groups = (count: number): RegExp => new RegExp(`${"(a)?".repeat(count)}(?<=a)b`);
  expect(formOf(patternOf(groups(140)))).toMatchObject({ kind: "refused", issue: { code: "MT2503" } });
  expect(formOf(patternOf(groups(120))).kind).toBe("table");
  const texts = (count: number): FormResult["kind"] => formOf(admitted(admitPattern(Array.from({ length: count }, () => ({ kind: "escaped" })), "", tables))).kind;
  expect([texts(256), texts(257)]).toEqual(["table", "refused"]);
});
