// The Rust of each form a text has.

import { describe, expect, test } from "bun:test";
import type { Expr, Type } from "../../../microts/compiler/backend/rust/ast.ts";
import { arm, deref, field, lit, match, pat, path, ref } from "../../../microts/compiler/backend/rust/build.ts";
import { printExpr, printType } from "../../../microts/compiler/backend/rust/print.ts";
import {
  cappedType, copiedText, givenText, hostArgument, hostResult, lentCapped, lentText, lentType, literal, onKnownText, ownedLiteral, ownedType,
  sourceOfCopy, staticText, strOf, textPattern,
} from "../../../microts/compiler/backend/rust/text-forms.ts";

const title = field(path("state"), "title");
const word = path("word");

test.each<[Type, string]>([
  [ownedType, "microts::Text"],
  [lentType(null), "microts::Str<'_>"],
  [lentType("a"), "microts::Str<'a>"],
  [cappedType(lit.int(8)), "microts::Cap<8>"],
  [staticText("x").type, "microts::Str<'static>"],
])("the type %#", (type, printed) => {
  expect(printType(type)).toBe(printed);
});

test.each<[Expr, string]>([
  [literal("a\"b", "owned"), 'microts::Text::from("a\\"b")'],
  [literal("", "owned"), "microts::Text::new()"],
  [literal("a", "lent"), 'microts::lit("a")'],
  [literal("a", "given"), 'microts::lit("a")'],
  [literal("a", "host"), '"a"'],
  // Half of a surrogate pair has no UTF-8.
  [literal("a\ud800", "lent"), 'microts::lit("a\ufffd")'],
  [lentText(title), "microts::lend(&state.title)"],
  // The variable holds a reference to the text.
  [lentText(deref(word)), "microts::lend(word)"],
  [lentText(deref(title)), "microts::lend(&*state.title)"],
  [lentCapped(title), "microts::lend_cap(&state.title)"],
  [copiedText(word), "microts::Text::from(word)"],
  [copiedText(literal("a", "lent")), 'microts::Text::from("a")'],
  [hostArgument(word), "microts::utf8(word)"],
  [hostArgument(literal("a", "lent")), '"a"'],
  [hostResult(word), "microts::from_utf8(word)"],
  [givenText(word), "word"],
  [givenText(lentText(title)), "&state.title"],
  [givenText(literal("a", "lent")), 'microts::lit("a")'],
  [strOf(givenText(word)), "word"],
  [strOf(givenText(lentText(title))), "microts::lend(&state.title)"],
  [strOf(ref(title)), "microts::lend(&state.title)"],
  [strOf(givenText(literal("a", "lent"))), 'microts::lit("a")'],
])("the expression %#", (expr, printed) => {
  expect(printExpr(expr)).toBe(printed);
});

test("a copy is found again, and so is a text of the program", () => {
  expect(sourceOfCopy(copiedText(word))).toBe(word);
  expect(sourceOfCopy(literal("a", "owned"))).toBeNull();
  expect(ownedLiteral(literal("a", "owned"))).toBe("a");
  expect(ownedLiteral(literal("a", "lent"))).toBeNull();
});

test("an operation on a text that becomes known is the literal in that position", () => {
  const known = literal("a", "lent");
  const on = (expr: Expr): Expr => (expr.kind === "call" ? { ...expr, args: [known] } : expr);
  expect(onKnownText(on(hostArgument(word)))).toEqual(literal("a", "host"));
  expect(onKnownText(on(copiedText(word)))).toEqual(literal("a", "owned"));
  expect(onKnownText(copiedText(word))).toBeNull();
});

describe("a switch on a text", () => {
  const arms = [arm(textPattern(["add", "plus"], "tested"), lit.int(1)), arm(textPattern(["stop"], "tested"), lit.int(2)), arm(pat.wildcard, lit.int(0))];

  test("compares in the order of the arms, and has the text once", () => {
    expect(printExpr(match(lentText(title), arms))).toBe(`match microts::lend(&state.title) {
    tested if tested == microts::lit("add") || tested == microts::lit("plus") => 1,
    tested if tested == microts::lit("stop") => 2,
    _ => 0,
}`);
  });
});
