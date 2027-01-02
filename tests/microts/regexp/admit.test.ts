// Patterns that are built from pieces, each refused one beside one that is accepted.

import { expect, test } from "bun:test";
import { admitPattern, type PatternPiece } from "../../../microts/compiler/regexp/admit.ts";
import { reportIssues } from "../../../microts/compiler/regexp/issues.ts";
import { Diagnostics } from "../../../microts/compiler/support/diag.ts";
import { SourceMap } from "../../../microts/compiler/support/span.ts";
import { tables } from "./differential.ts";
import { issuesOf, patternOf, pieces } from "./patterns.ts";

const ESCAPED: PatternPiece = { kind: "escaped" };
const COMPUTED = { kind: "computed" } as const;

const codes = (parts: readonly PatternPiece[], flags: string | undefined): readonly string[] => issuesOf(admitPattern(parts, flags, tables)).map((issue) => `${issue.code}@${issue.range.start}`);

test("text that is known at run time only", () => {
  expect(codes(pieces("^", COMPUTED, "$"), "")).toEqual(["MT2502@1"]);
  expect(codes(pieces(COMPUTED, "|", COMPUTED), "g")).toEqual(["MT2502@0", "MT2502@1"]);
  expect(codes(pieces("^", { kind: "escaped" }, "$"), "")).toEqual([]);
  expect(codes(pieces("^", "ab", "$"), "")).toEqual([]);
});

test("flags that are known at run time only", () => {
  expect(codes(pieces("a"), undefined)).toEqual(["MT2502@0"]);
  expect(codes(pieces("a"), "gi")).toEqual([]);
});

test.each([
  ["[", "]", "[^/]", "/"],
  ["(?<", ">a)", "(?<n>a)", ""],
  ["\\", "", "\\\\", ""],
  ["\\u{", "}", "\\u{61}", ""],
  ["\\u00", "", "\\u0061", ""],
  ["\\x4", "", "\\x41", ""],
  ["\\c", "", "\\cA", ""],
  ["\\p{", "}", "\\p{L}", ""],
  ["(?i", ":a)", "(?i:a)", ""],
  ["(?<n>a)\\k", "", "(?<n>a)\\k<n>", ""],
  ["(?<\\u00", ">a)", "(?<\\u0061>a)", ""],
  ["a{", "}", "a{2}", ""],
  ["a{2,", "}", "a{2,3}", ""],
])("escaped text is refused between %p and %p and accepted between %p and %p", (before, after, goodBefore, goodAfter) => {
  expect(codes(pieces(before, { kind: "escaped" }, after), "u").map((code) => code.slice(0, 6))).toEqual(["MT2505"]);
  expect(codes(pieces(goodBefore, { kind: "escaped" }, goodAfter), "u")).toEqual([]);
});

test.each([
  ["a{2,1}", ""], ["(?<=a)*", ""], ["a**", ""], ["a)", ""], ["[b-a]", ""], ["(?<n>a)(?<n>b)", ""], ["(?<n>a)\\k<m>", ""], ["(?i-i:a)", ""], ["(?<1", ""], ["(?<>", ""],
  ["\\p{Nope}", "u"], ["\\2", "u"], ["{", "u"], ["}", "u"], ["\\-", "u"], ["\\u{110000}", "u"], ["\\01", "u"],
  ["[a&&&", "v"], ["[b-a", "v"], ["[(", "v"],
])("an error in %p keeps its code when escaped text follows, flags %p", (text, flags) => {
  const alone = issuesOf(admitPattern(pieces(text), flags, tables));
  const followed = issuesOf(admitPattern(pieces(text, { kind: "escaped" }), flags, tables));
  expect(alone).toMatchObject([{ code: "MT2501" }]);
  expect(followed).toEqual(alone);
});

test("escaped text in a class with an operation", () => {
  expect(codes(pieces("[a&&b", ESCAPED, "]"), "v")).toEqual(["MT2505@5"]);
  expect(codes(pieces("[a&&b]", ESCAPED), "v")).toEqual([]);
});

test("a repetition of escaped text needs a group", () => {
  expect(codes(pieces({ kind: "escaped" }, "+"), "")).toEqual(["MT2501@0"]);
  expect(codes(pieces("a", { kind: "escaped" }, "+"), "")).toEqual(["MT2501@1"]);
  expect(codes(pieces("(?:", { kind: "escaped" }, ")+"), "")).toEqual([]);
});

test("the properties source and flags", () => {
  const pattern = patternOf("a/b", "yg");
  expect([pattern.source, pattern.flags]).toEqual(["a\\/b", "gy"]);
  expect(admitPattern([ESCAPED], "", tables)).toMatchObject({ kind: "pattern", source: undefined });
});

test("issues become diagnostics at the place the caller names", () => {
  const sources = new SourceMap();
  const source = "const re = /a[b-a]/gg;";
  const file = sources.addFile("/p/main.ts", source);
  const diagnostics = new Diagnostics();
  const literal = source.indexOf("/a") + 1;
  for (const [text, flags] of [["a[b-a]", "g"], ["a[b-a]", "gg"]] as const) {
    reportIssues(diagnostics, issuesOf(admitPattern(pieces(text), flags, tables)), ({ start, end }, part) => {
      const from = part === "flags" ? source.lastIndexOf("/") + 1 : literal;
      return { file, start: from + start, end: from + end };
    });
  }
  expect(diagnostics.all().map(({ code, primary }) => [code, sources.text(primary)])).toEqual([["MT2501", "b-a"], ["MT2501", "g"]]);
  expect(diagnostics.all()[1]?.primary.start).toBe(source.lastIndexOf("g"));
});
