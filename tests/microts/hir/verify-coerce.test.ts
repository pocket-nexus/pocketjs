import { expect, test } from "bun:test";
import type { HirCoerceKind, HirNarrowKind } from "../../../microts/compiler/hir/nodes.ts";
import { coercionIsLegal, findCoercion, findNarrowing, narrowIsLegal } from "../../../microts/compiler/hir/verify.ts";
import type { TyId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { printTy } from "../../../microts/compiler/types/print.ts";
import { field, literals, object, optional, recursive, variant } from "../types/helpers.ts";

const t = new TypeInterner();
const { i32, str, f64, bool } = t;
const ab = literals(t, "a", "b");
const a = literals(t, "a");
const onlyTrue = t.enumOf(t.internEnum([true]));
const px = t.newtypeOf(t.internNewtype("Px", t.f32, "px"));
const point = object(t, [field("x", i32), field("y", i32)]);
const circle = variant(t, "circle", field("r", i32));
const wideCircle = variant(t, "circle", field("r", i32), field("extra", str));
const square = variant(t, "square", field("side", i32));
const label = variant(t, "label", field("text", str));
const two = t.unionOf(t.internUnion("kind", [circle, square]));
const three = t.unionOf(t.internUnion("kind", [circle, square, label]));

const coercions: readonly (readonly [HirCoerceKind, from: TyId, to: TyId])[] = [
  ["some", i32, t.option(i32)],
  ["some", i32, t.option(f64)],
  ["some", a, t.option(ab)],
  ["int-widen", i32, t.i64],
  ["int-widen", t.u8, t.i16],
  ["int-widen", t.u32, t.usize],
  ["int-widen", t.usize, t.u64],
  ["int-to-float", t.u64, t.f32],
  ["float-widen", t.f32, f64],
  ["enum-widen", a, ab],
  ["enum-widen", onlyTrue, bool],
  ["enum-to-str", ab, str],
  ["enum-to-int", literals(t, 1, 255), t.u8],
  ["newtype-wrap", t.f32, px],
  ["newtype-wrap", i32, px],
  ["newtype-unwrap", px, t.f32],
  ["fixed-to-array", t.fixed(i32, 2), t.array(i32)],
  ["fixed-to-array", t.tuple([]), t.array(i32)],
  ["cap-to-plain", t.cap(str, 4), str],
  ["plain-to-cap", str, t.cap(str, 4)],
  ["widen-object", point, object(t, [field("x", i32)])],
  ["widen-object", point, object(t, [field("x", i32), optional("z", i32)])],
  ["widen-object", point, object(t, [field("x", f64), optional("y", i32)])],
  ["widen-object", object(t, [optional("x", i32)]), object(t, [field("x", t.option(i32))])],
  ["variant-to-union", t.object(circle.shape), two],
  ["variant-to-union", t.object(wideCircle.shape), two],
  ["union-widen", two, three],
  ["to-view", str, t.view],
  ["to-view", f64, t.view],
  ["to-view", bool, t.view],
  ["to-view", t.option(str), t.view],
  ["to-view", t.option(t.view), t.view],
  ["to-view", t.array(i32), t.view],
  ["to-view", t.option(t.array(t.option(t.view))), t.view],
  ["from-never", t.never, i32],
  ["from-never", t.never, t.unit],
  ["from-never", t.never, t.view],
  ["from-never", t.never, t.option(i32)],
  ["from-never", t.never, t.cap(str, 4)],
  ["map-array", t.array(t.never), t.array(i32)],
  ["map-option", t.option(i32), t.option(f64)],
  ["map-array", t.array(a), t.array(ab)],
  ["map-array", t.array(t.array(i32)), t.array(t.array(f64))],
  ["map-fixed", t.fixed(i32, 2), t.fixed(f64, 2)],
  ["map-tuple", t.tuple([i32, str]), t.tuple([f64, str])],
  ["map-tuple", t.tuple([a, literals(t, "b")]), t.fixed(ab, 2)],
];

/** Pairs no coercion relates. */
const unrelated: readonly (readonly [from: TyId, to: TyId])[] = [
  [i32, i32],
  [t.i64, i32],
  [i32, t.u32],
  [t.usize, t.u32],
  [t.u64, t.usize],
  [f64, t.f32],
  [f64, i32],
  [ab, a],
  [literals(t, "a", 1), str],
  [literals(t, -1), t.u8],
  [literals(t, 0.5), i32],
  [i32, str],
  [t.option(i32), i32],
  [t.array(i32), t.fixed(i32, 2)],
  [t.fixed(i32, 2), t.fixed(f64, 3)],
  [object(t, [field("x", i32)]), point],
  [object(t, [optional("x", i32)]), object(t, [field("x", i32)])],
  [point, object(t, [field("x", str)])],
  [t.object(label.shape), two],
  [three, two],
  // Function types match exactly.
  [t.fn([], i32), t.fn([], t.unit)],
  [t.fn([], t.unit), t.fn([i32], t.unit)],
  [t.cell(i32, "write", "solid-signal"), t.fn([i32], t.unit)],
  [object(t, [field("on", t.fn([], i32))]), object(t, [field("on", t.fn([], t.unit))])],
  [point, t.view],
  [ab, t.view],
  [px, t.view],
  [t.fixed(i32, 2), t.view],
  [t.option(point), t.view],
  [t.fn([], t.view), t.view],
  [i32, t.never],
];

const name = (ty: TyId): string => printTy(t, ty, { expand: true });

test("each kind of coercion and the pairs it relates", () => {
  for (const [how, from, to] of coercions) {
    expect(`${name(from)} → ${name(to)}: ${findCoercion(t, from, to)}`).toBe(`${name(from)} → ${name(to)}: ${how}`);
    expect(coercionIsLegal(t, how, from, to)).toBe(true);
    // The kind is determined by the pair.
    for (const [other] of coercions) expect(coercionIsLegal(t, other, from, to)).toBe(other === how);
  }
});

test("pairs without a coercion", () => {
  for (const [from, to] of unrelated) expect(`${name(from)} → ${name(to)}: ${findCoercion(t, from, to)}`).toBe(`${name(from)} → ${name(to)}: null`);
});

test("recursive types convert when everything in their cycle does", () => {
  const tree = (at: number, value: TyId): TyId => recursive(t, `Tree${at}`, (self) => [field("value", value), field("children", t.array(self))]);
  const ints = tree(0, i32);
  expect(findCoercion(t, ints, tree(1, f64))).toBe("widen-object");
  expect(findCoercion(t, ints, tree(2, str))).toBeNull();
});

test("a pair that failed inside a cycle is not taken as converted elsewhere", () => {
  const node = (name: string, leaf: TyId, more: (self: TyId) => TyId): TyId => recursive(t, name, (self) => [field("a", more(self)), field("z", leaf)]);
  const inner = (self: TyId): TyId => object(t, [field("up", t.array(self))]);
  const from = node("From", i32, inner);
  const to = node("To", str, inner);
  // `inner(From)` converts to `inner(To)` only if `From` converts to `To`, which `z` prevents.
  expect(findCoercion(t, object(t, [field("p", t.option(from)), field("q", inner(from))]), object(t, [field("q", inner(to))]))).toBeNull();
});

test("each kind of narrowing and the pairs it relates", () => {
  const narrowings: readonly (readonly [HirNarrowKind, from: TyId, to: TyId])[] = [
    ["some", t.option(i32), i32],
    ["variant", two, t.object(circle.shape)],
    ["subunion", three, two],
    ["subenum", ab, a],
    ["subenum", bool, onlyTrue],
    ["never", two, t.never],
    ["never", t.option(i32), t.never],
    ["int-to-enum", i32, literals(t, 0, 1)],
    ["int-to-enum", t.usize, literals(t, 3)],
    ["str-to-enum", str, ab],
    ["map-array", t.array(t.option(i32)), t.array(i32)],
    ["map-array", t.array(t.array(two)), t.array(t.array(t.object(circle.shape)))],
  ];
  for (const [how, from, to] of narrowings) {
    expect(`${name(from)} → ${name(to)}: ${findNarrowing(t, from, to)}`).toBe(`${name(from)} → ${name(to)}: ${how}`);
    for (const [other] of narrowings) expect(narrowIsLegal(t, other, from, to)).toBe(other === how);
  }
  const none: readonly (readonly [from: TyId, to: TyId])[] = [
    [i32, i32],
    [i32, t.option(i32)],
    [t.option(two), t.object(circle.shape)],
    [two, t.object(label.shape)],
    [two, three],
    [a, ab],
    [str, literals(t, 1)],
    [str, literals(t, "a", 1)],
    [i32, ab],
    [i32, literals(t, 1, "a")],
    [f64, literals(t, 1)],
    [t.never, i32],
    [t.never, t.never],
    [t.array(i32), t.array(str)],
  ];
  for (const [from, to] of none) expect(`${name(from)} → ${name(to)}: ${findNarrowing(t, from, to)}`).toBe(`${name(from)} → ${name(to)}: null`);
});
