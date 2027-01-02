import { describe, expect, test } from "bun:test";
import { containsPlace, elementOf, forgetIndices, forgetLocal, indexLocals, samePlace, writtenAlike } from "../../../microts/compiler/mir/dataflow-places.ts";
import type { Place } from "../../../microts/compiler/mir/nodes.ts";
import { placesOverlap } from "../../../microts/compiler/mir/place.ts";
import { forEachPlace, forEachStmt } from "../../../microts/compiler/mir/walk.ts";
import { assert } from "../../../microts/compiler/support/assert.ts";
import { idOf, type MirLocalId } from "../../../microts/compiler/support/ids.ts";
import { functions, parse } from "../passes/kit.ts";
import { fnNamed } from "./verify-kit.ts";

/** The places as the text form of MIR has them, all of one program. */
function places<const T extends readonly string[]>(...texts: T): { readonly [K in keyof T]: Place } {
  const lines = texts.map((text) => `eval read ${text}`).join("\n");
  const { program } = parse(functions(`fn @f(_0: [[i32]], _1: i32, _2: i32, _3: (i32, (i32, bool))) -> unit role=function {\n${lines}\n}`));
  const fn = fnNamed(program, "f");
  const found: Place[] = [];
  assert(fn.body !== null, "the function has a body");
  forEachStmt(fn.body, (stmt) => {
    let whole: Place | null = null;
    // The operands inside a place are visited too.
    forEachPlace(stmt, fn, (place) => void (whole = whole === null || place.proj.length > whole.proj.length ? place : whole));
    if (whole !== null) found.push(whole);
  });
  return found as { [K in keyof T]: Place };
}

const local = (n: number) => idOf<MirLocalId>(n);

describe("containment", () => {
  const [row, sameRow, otherRow, cell, constant] = places("_0[read _1]", "_0[read _1]", "_0[read _2]", "_0[read _1][0i32]", "_0[0i32]");

  test("a place contains itself and its parts", () => {
    expect(samePlace(row, sameRow)).toBe(true);
    expect(containsPlace(row, cell)).toBe(true);
    expect(containsPlace(cell, row)).toBe(false);
  });

  test("positions in different locals may be one, and are not known to be", () => {
    expect(placesOverlap(row, otherRow)).toBe(true);
    expect(containsPlace(row, otherRow)).toBe(false);
    expect(containsPlace(constant, row)).toBe(false);
  });

  test("the fields of a tuple", () => {
    const [whole, first, second, inner] = places("_3", "_3.0", "_3.1", "_3.1.0");
    expect(containsPlace(whole, inner)).toBe(true);
    expect(containsPlace(second, inner)).toBe(true);
    expect(containsPlace(first, inner)).toBe(false);
  });
});

describe("a position nobody knows", () => {
  const [row, otherRow, constant] = places("_0[read _1]", "_0[read _2]", "_0[0i32]");
  const any = forgetLocal(row, local(1));

  test("overlaps every element and is known to be none, itself included", () => {
    expect(placesOverlap(any, otherRow)).toBe(true);
    expect(placesOverlap(any, constant)).toBe(true);
    expect(samePlace(any, any)).toBe(false);
    expect(writtenAlike(any, any)).toBe(true);
    expect(writtenAlike(any, forgetLocal(otherRow, local(2)))).toBe(true);
  });

  test("the other positions stay", () => {
    const [both] = places("_0[read _1][read _2]");
    expect(indexLocals(both)).toEqual([local(1), local(2)]);
    expect(indexLocals(forgetLocal(both, local(1)))).toEqual([local(2)]);
    expect(indexLocals(forgetIndices(both, () => true))).toEqual([]);
    expect(forgetLocal(constant, local(1))).toEqual(constant);
  });
});

test("the element of a loop is one element, and may be any other one", () => {
  const [array, constant] = places("_0", "_0[0i32]");
  const element: Place = { ...array, proj: [elementOf(local(2), constant.ty)] };
  expect(samePlace(element, { ...element })).toBe(true);
  expect(placesOverlap(element, constant)).toBe(true);
  expect(containsPlace(array, element)).toBe(true);
});
