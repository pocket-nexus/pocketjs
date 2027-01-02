// The absent values of a type, as sets that do not depend on the nesting of the options.

import { expect, test } from "bun:test";
import { absencesOf, admits, presentPart, withAbsences, withoutAbsence } from "../../../microts/compiler/types/absence.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";

const t = new TypeInterner();
const orUndefined = t.option(t.str);
const orNull = t.option(t.str, "null");
const orBoth = t.option(orNull);

test("the absent values of a type, outermost first", () => {
  expect([t.str, orUndefined, orNull, orBoth].map((ty) => absencesOf(t, ty))).toEqual([[], ["undefined"], ["null"], ["undefined", "null"]]);
  expect([t.unit, t.null, t.option(t.null)].map((ty) => absencesOf(t, ty))).toEqual([["undefined"], ["null"], ["undefined", "null"]]);
  expect([orBoth, orNull, t.null].map((ty) => admits(t, ty, "null"))).toEqual([true, true, true]);
  expect([orNull, t.str, t.null].map((ty) => admits(t, ty, "undefined"))).toEqual([false, false, false]);
});

test("what is left without every absent value", () => {
  expect([t.str, orUndefined, orNull, orBoth].map((ty) => presentPart(t, ty))).toEqual([t.str, t.str, t.str, t.str]);
  expect([t.unit, t.null, t.option(t.null)].map((ty) => presentPart(t, ty))).toEqual([t.never, t.never, t.never]);
});

test("adding and removing one absent value", () => {
  expect(withAbsences(t, t.str, ["null", "undefined"])).toBe(orBoth);
  expect(withAbsences(t, t.str, ["undefined", "null"])).toBe(orBoth);
  expect(withoutAbsence(t, orBoth, "null")).toBe(orUndefined);
  expect(withoutAbsence(t, orBoth, "undefined")).toBe(orNull);
  expect(withoutAbsence(t, orNull, "undefined")).toBe(orNull);
  expect(withoutAbsence(t, t.option(t.null), "null")).toBe(t.unit);
  expect(withoutAbsence(t, t.null, "null")).toBe(t.never);
});
