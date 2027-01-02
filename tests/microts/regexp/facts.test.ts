// What a program can rely on for every match, and the classes that see halves of characters.

import { expect, test } from "bun:test";
import { cutIssue, halfIssues } from "../../../microts/compiler/regexp/admit.ts";
import { patternOf } from "./patterns.ts";

test.each([
  [/(a)(b)?/, [true, false]],
  [/(a)|b/, [false]],
  [/(?:(a)|(a)b)/, [false, false]],
  [/(?:(a))+/, [true]],
  [/(?:(a))*/, [false]],
  [/(?:(a)){0}b/, [false]],
  [/(?=(a))a/, [true]],
  [/(?!(a))b/, [false]],
  [/((a)|b)/, [true, false]],
] as const)("the groups of %p that take part in every match", (literal, always) => {
  expect(patternOf(literal).facts.groups.map((group) => group.always)).toEqual([...always]);
});

test("a name of two groups is present when each way has one of them", () => {
  const { groups, names } = patternOf("(?<y>\\d{4})-x|x-(?<y>\\d{4})").facts;
  expect(groups.map((group) => group.always)).toEqual([false, false]);
  expect(names).toEqual([{ name: "y", groups: [1, 2], always: true }]);
  expect(patternOf("(?<y>\\d)|x").facts.names).toEqual([{ name: "y", groups: [1], always: false }]);
});

test.each([
  [/^a/, true], [/^a|^b/, true], [/^a|b/, false], [/^a/m, false], [/(?:^a)+/, true], [/(?:^a)*/, false], [/\b^a/, true], [/a^/, false],
] as const)("%p starts at the start of the text only: %p", (literal, anchored) => {
  expect(patternOf(literal).facts.anchored).toBe(anchored);
});

const halfClasses = (literal: RegExp): readonly string[] => halfIssues(patternOf(literal).resolved, "text").map(({ range }) => literal.source.slice(range.start, range.end));

test.each([
  // Each tells a half from U+FFFD.
  [/[\uD800-\uDBFF]/, ["[\\uD800-\\uDBFF]"]],
  [/[\uDC00-\uDFFF]/, ["[\\uDC00-\\uDFFF]"]],
  [/[\uD800-\uDFFF]/u, ["[\\uD800-\\uDFFF]"]],
  // With u the two are never one character.
  [/[\uD800-\uDBFF][\uDC00-\uDFFF]/u, ["[\\uD800-\\uDBFF]", "[\\uDC00-\\uDFFF]"]],
  [/[\uE000-\uFFFF]/, ["[\\uE000-\\uFFFF]"]],
  [/[\uD800-\uDBFF][a\uDC00-\uDFFF]/, ["[\\uD800-\\uDBFF]", "[a\\uDC00-\\uDFFF]"]],
  // Between two iterations the class stands beside itself.
  [/(?:[\uD800-\uDBFF])+[\uDC00-\uDFFF]/, ["[\\uD800-\\uDBFF]"]],
  [/[\uD800-\uDBFF](?:[\uDC00-\uDFFF])+/, ["[\\uDC00-\\uDFFF]"]],
  // These do not, or name a whole character by its halves.
  [/[\uD800-\uDBFF][\uDC00-\uDFFF]/, []],
  [/(?:\ud83d[\ude00-\ude4f])+/, []],
  [/[^a]/, []],
  [/[\u{1f600}-\u{1f64f}]/u, []],
  [/[\uD800-\uFFFF]/, []],
] as const)("classes of halves in %p", (literal, expected) => {
  expect(halfClasses(literal)).toEqual([...expected]);
});

test("a class of halves is an error on one code unit and a warning on other texts", () => {
  const pattern = patternOf(/[\uD800-\uDBFF]/).resolved;
  expect(halfIssues(pattern, "oneUnit")).toMatchObject([{ code: "MT2506", severity: "error", help: expect.stringContaining("charCodeAt") }]);
  expect(halfIssues(pattern, "text")).toMatchObject([{ code: "MT2506", severity: "warning" }]);
  expect(halfIssues(patternOf(/[a-z]/).resolved, "oneUnit")).toEqual([]);
});

test("a piece that can be half of a character", () => {
  const dot = patternOf(/(.)x?(a)/).facts;
  expect(cutIssue(dot, 1)).toMatchObject({ code: "MT2509", severity: "warning" });
  expect(cutIssue(dot, 2)).toBeUndefined();
  expect(cutIssue(patternOf(/(.)x?(a)/u).facts, 1)).toBeUndefined();
  expect(cutIssue(patternOf(/./).facts, 0)).toMatchObject({ code: "MT2509" });
  expect(cutIssue(patternOf(/,/).facts, "between")).toBeUndefined();
  expect(cutIssue(patternOf(/(?:)/).facts, "between")).toMatchObject({ code: "MT2509" });
  // A search finds the first half first, and the run takes both.
  expect(cutIssue(patternOf(/[^,]+/).facts, 0)).toBeUndefined();
});

// Each pattern cuts a character of the text on the guest, in the whole match (0) or in a group.
test.each([
  // The run prefers to be empty, so the search goes on at the second half.
  [/[^]*?[\udc00-\udfff]*/, 0, "\u{1f600}"],
  // The lookahead ends inside the pair.
  [/(?=(\ud83d))\ud83d\ude00a/, 1, "\u{1f600}a"],
  // The reference compares with a group that starts with the run.
  [/([^]+)\1[^]*/, 0, "\u{1f600}\u{1fa00}\u{1fa01}"],
  [/((?:[^]+))-?\1[^]*/, 0, "\u{1f600}\u{1fa00}\u{1fa01}"],
  [/(?<n>[^]+)\k<n>[^]*/, 0, "\u{1f600}\u{1fa00}\u{1fa01}"],
] as const)("%p can cut a character in piece %p", (literal, piece, input) => {
  const found = [...input.matchAll(new RegExp(literal, "g"))].map((match) => match[piece]);
  expect(found.some((text) => text !== undefined && !text.isWellFormed())).toBe(true);
  expect(cutIssue(patternOf(literal).facts, piece)).toMatchObject({ code: "MT2509" });
});

test("a reference to a group after the leading run leaves the start of the match whole", () => {
  expect(cutIssue(patternOf(/[^,]+,(a)\1;/).facts, 0)).toBeUndefined();
  expect(cutIssue(patternOf(/([^,]+),(a)\2;/).facts, 0)).toBeUndefined();
});
