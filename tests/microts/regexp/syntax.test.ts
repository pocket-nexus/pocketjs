// The parser against the guest's constructor, and the positions and messages of its errors.

import { expect, test } from "bun:test";
import { sourceText } from "../../../microts/compiler/regexp/admit.ts";
import { flagsText, parseFlags } from "../../../microts/compiler/regexp/flags.ts";
import { random } from "../support/random.ts";
import { compareSyntax } from "./differential.ts";
import { damage, drawFlags, drawSyntaxSoup, PatternGenerator } from "./generate.ts";
import { guestAccepts } from "./guest.ts";
import { admitLiteral, issuesOf, patternOf } from "./patterns.ts";

test.each([1, 2, 3, 4])("construction agrees with the guest, seed %p", (seed) => {
  const { differences, accepted, refused } = compareSyntax(seed, 5000);
  expect(differences).toEqual([]);
  expect(accepted).toBeGreaterThan(1500);
  expect(refused).toBeGreaterThan(1500);
});

test("flags", () => {
  const letters = [..."dgimsuvyxI"];
  const texts = ["", ...letters, ...letters.flatMap((a) => letters.map((b) => a + b)), "dgimsuy", "yusmigd", "dgimsvy", "gimg"];
  for (const text of texts) {
    const result = parseFlags(text);
    expect([text, result.kind === "flags"]).toEqual([text, guestAccepts("a", text)]);
    if (result.kind === "flags") expect(flagsText(result.flags)).toBe(new RegExp("a", text).flags);
  }
  expect(parseFlags("gig")).toMatchObject({ kind: "invalid", at: 2 });
});

test("the property source", () => {
  const draw = random(5);
  let compared = 0;
  for (let round = 0; round < 5000; round++) {
    const flags = drawFlags(draw);
    let text = draw(3) === 0 ? drawSyntaxSoup(draw) : new PatternGenerator(draw, { flags, everything: true }).pattern();
    if (draw(2) === 0) text = damage(draw, text);
    if (!guestAccepts(text, flags)) continue;
    compared++;
    expect([text, sourceText(text)]).toEqual([text, new RegExp(text, flags).source]);
  }
  expect(compared).toBeGreaterThan(2000);
  for (const text of ["", "/", "[/]", "\\/", "a\nb", "\\\n", "[\n/]", "\u2028", "\\\\/", "[\\]/]/"]) expect(sourceText(text)).toBe(new RegExp(text).source);
});

/** Text, flags, code, the part that is marked. Each stands beside a pattern that is accepted. */
const REFUSED: readonly (readonly [text: string, flags: string, code: string, marked: string, accepted: string])[] = [
  ["a(b", "", "MT2501", "(b", "a(b)"],
  ["a)b", "", "MT2501", ")", "a\\)b"],
  ["[b-a]", "", "MT2501", "b-a", "[a-b]"],
  ["a{2,1}", "", "MT2501", "{2,1}", "a{1,2}"],
  ["*a", "", "MT2501", "*", "a*"],
  ["(?<n>a)(?<n>b)", "", "MT2501", "n", "(?<n>a)|(?<n>b)"],
  ["(?<n>a)\\k<m>", "", "MT2501", "\\k<m>", "(?<n>a)\\k<n>"],
  ["\\1(a)\\2", "u", "MT2501", "\\2", "\\1(a)"],
  ["{", "u", "MT2501", "{", "\\{"],
  ["\\p{Nope}", "u", "MT2501", "\\p{Nope}", "\\p{L}"],
  ["(?<=a)*", "", "MT2501", "*", "(?:(?<=a))*"],
  ["(?i-i:a)", "", "MT2501", "(?i-", "(?i:a)"],
  ["\\é", "u", "MT2503", "\\é", "é"],
  ["[\\w--a&&b]", "v", "MT2503", "&&", "[[\\w--a]&&b]"],
  ["[[a]&&[^&&b]]", "v", "MT2503", "&&", "[[a]&&[^\\&b]]"],
  // After `&&` a third `&` is an operand for no engine.
  ["[a&&&]", "v", "MT2501", "&", "[a&&\\&]"],
  ["[\\w&&&b]", "v", "MT2501", "&", "[\\w&&b]"],
  ["[\\w--a&&&b]", "v", "MT2501", "&", "[[\\w--a]&&b]"],
  // The guest loses track of an operation in a class that stands after another member.
  ["[[x][a&&y]]", "v", "MT2503", "&&", "[[a&&y][x]]"],
  ["[\\w[a--[y]]]", "v", "MT2503", "--", "[[a--[y]]\\w]"],
  ["[\\p{L}[^[a&&[b]]]]", "v", "MT2503", "&&", "[\\p{L}[^[[a]&&[b]]]]"],
  ["[x-z[\\w&&y]]", "v", "MT2503", "&&", "[x-z[[\\w]&&y]]"],
  // The guest lets a nested negated class hold the empty text.
  ["[^\\q{ab}]", "v", "MT2501", "[^\\q{ab}]", "[^\\q{a|b}]"],
  ["[^\\q{}]", "v", "MT2501", "[^\\q{}]", "[^\\q{a}]"],
  ["[x[^\\q{}]]", "v", "MT2503", "[^\\q{}]", "[x[^\\q{a}]]"],
  ["a{70000}", "", "MT2504", "{70000}", "a{60000}"],
];

test.each(REFUSED)("/%s/%s is refused with %s", (text, flags, code, marked, accepted) => {
  const [issue, ...others] = issuesOf(admitLiteral(text, flags));
  expect(others).toEqual([]);
  expect(issue).toMatchObject({ code, severity: "error" });
  expect(text.slice(issue?.range.start, issue?.range.end)).toBe(marked);
  expect(issuesOf(admitLiteral(accepted, flags))).toEqual([]);
});

test("classes of the flag v: every two members with a nested class around or beside them", () => {
  const members = ["a", "\\w", "[b]", "a-c", "\\q{a|K}", "\\q{}", "\\q{ab}", "[\\q{}]", "&", "\\&", "-"];
  const inner = members.flatMap((a) => [a, ...members.flatMap((b) => ["", "&&", "--"].map((operator) => a + operator + b))]);
  const texts = inner.flatMap((text) => [`[${text}]`, `[^${text}]`, `[[${text}]]`, ...members.flatMap((member) => [`[${member}[${text}]]`, `[[${text}]${member}]`, `[${member}&&[${text}]]`])]);
  const differences: string[] = [];
  let accepted = 0;
  for (const text of texts) {
    const codes = issuesOf(admitLiteral(text, "v")).map((issue) => issue.code);
    const guest = guestAccepts(text, "v");
    if (codes.length === 0) accepted++;
    if (guest ? codes.includes("MT2501") : codes.length === 0) differences.push(`${text}: guest ${guest ? "accepts" : "refuses"}, parser ${codes.join(" ")}`);
  }
  expect(differences).toEqual([]);
  expect(accepted).toBeGreaterThan(1000);
});

test("groups are numbered by their opening parenthesis", () => {
  const { groups } = patternOf(/(?<a>(b)(?:c))(?<d>e)?/).resolved.syntax;
  expect(groups.map(({ index, name }) => [index, name])).toEqual([[1, "a"], [2, undefined], [3, "d"]]);
});
