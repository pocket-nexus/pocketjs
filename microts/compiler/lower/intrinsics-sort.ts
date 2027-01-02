// Sorting. Both forms are the statement `sortBy`, which runs a comparison on two elements.
//
// - Without a comparator the elements are compared as text, in UTF-16 code unit order: the
//   order of JavaScript for numbers too, `[10, 9].sort()` is `[10, 9]`.
// - An element that is `undefined` is never given to the comparator and comes after every other one.
// - JavaScript reads the elements before the first comparison and stores them after the last
//   one. The alias analysis rejects a comparator that uses the array. Where the lowering
//   cannot see that one does not (`sourceUse` is the coarser of the two), and for a fixed
//   array, which `sortBy` does not take, a copy is sorted and stored back.
// - A comparator can write the two elements it gets. `sortBy` lends them for reading, so the
//   positions are sorted instead: a comparison works on values of its own for the elements
//   that are written and stores them back at their positions when it has ended.

import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import type { TyId } from "../support/ids.ts";
import { target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { takeFrom } from "./expr.ts";
import { type Callback, lowerCallback, runCallback } from "./inline.ts";
import { argAt, arrayArg, copyOfArray, elementOf, placeOf, rtValue } from "./intrinsics-args.ts";
import { writesParam } from "./intrinsics-loop.ts";
import { sourceUse } from "./intrinsics-source.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { sameArray } from "./notes.ts";
import { ifPresent } from "./place-option.ts";
import { readTarget, withTarget } from "./targets.ts";

/** Writes the order of the elements `a` and `b` to `into`, which has the type `ty`. */
interface Comparison {
  readonly ty: TyId;
  /** Whether the comparison writes through the element at each side. */
  readonly writes: readonly [boolean, boolean];
  readonly compare: (a: Place, b: Place, into: Place) => void;
}

const sort: IntrinsicLowering = (cx, expr) => {
  const { types } = cx.shared;
  const array = arrayArg(cx, expr, "name");
  const comparison = comparisonOf(cx, expr);
  withTarget(cx, array, (place) => {
    if (comparison.writes.includes(true)) return sortPositions(cx, place, comparison);
    const isFixed = types.get(place.ty).kind === "fixed";
    if (!isFixed && (expr.args.length === 1 || !sourceUse(cx, expr, place).touches)) return sortPlace(cx, place, comparison);
    const ty = isFixed ? types.array(elementOf(cx, place.ty)) : place.ty;
    const sorted = placeOf(copyOfArray(cx, target(place), ty));
    const content = sameArray(cx, place);
    sortPlace(cx, sorted, comparison);
    storeElements(cx, place, sorted, content);
  });
  return cx.f.unit();
};

/** The new array is no place the comparator knows. */
const toSorted: IntrinsicLowering = (cx, expr) => {
  const array = arrayArg(cx, expr, "read");
  const comparison = comparisonOf(cx, expr);
  const out = copyOfArray(cx, array, cx.ty(expr));
  const sortOut = comparison.writes.includes(true) ? sortPositions : sortPlace;
  sortOut(cx, placeOf(out), comparison);
  return out;
};

function sortPlace(cx: FnCx, place: Place, comparison: Comparison): void {
  const { f } = cx;
  f.sortBy({ target: place, result: { ty: comparison.ty } }, (a, b, result) => compareElements(cx, comparison, f.local(a), f.local(b), f.local(result)));
}

/** Compares two elements. An absent one is greater than every other one, and the comparison does not get it. */
function compareElements(cx: FnCx, { ty, compare }: Comparison, a: Place, b: Place, into: Place): void {
  const { f } = cx;
  const { i32 } = cx.shared.types;
  const element = cx.shared.types.get(a.ty);
  // `null` is a value like any other here: the comparator takes it, and its text is "null".
  const hasUndefined = element.kind === "option" && element.absent === "undefined";
  if (!hasUndefined) return compare(a, b, into);
  const order = (value: number) => f.assign(into, ty === i32 ? rv.use(f.i32(value)) : rv.cast(f.i32(value), ty));
  const byPresence = (of: Place, some: () => void, none: () => void) =>
    f.match(
      of,
      [
        { pattern: { kind: "some" }, body: some },
        { pattern: { kind: "none" }, body: none },
      ],
      { exhaustive: true },
    );
  byPresence(
    a,
    () => byPresence(b, () => compare(a, b, into), () => order(-1)),
    () => byPresence(b, () => order(1), () => order(0)),
  );
}

/**
 * Sorts the positions of an array whose elements the comparison writes. The two positions of
 * a comparison are different ones, so storing one element back does not undo the other, and
 * the array has no other use while the comparison runs (the alias analysis rejects it). The
 * sorted positions name every element once, so each can leave the array.
 */
function sortPositions(cx: FnCx, place: Place, comparison: Comparison): void {
  const { f } = cx;
  const { types } = cx.shared;
  const { i32 } = types;
  const elem = elementOf(cx, place.ty);
  const count = rtValue(cx, "seq.length", [op.read(place)], i32);
  const newArray = (of: TyId): Place => placeOf(rtValue(cx, "seq.withCapacity", [count], types.array(of)));
  const push = (to: Place, value: Operand): void => f.eval(rv.rt("seq.push", [op.read(to), value], types.unit));
  const element = (position: Place): Place => f.project(place, proj.index(f.read(f.let(i32, rv.use(op.read(position)), "position"))));

  const content = sameArray(cx, place);
  const positions = newArray(i32);
  f.forRange({ name: "i", from: f.i32(0), to: count }, (i) => push(positions, f.read(i)));
  f.sortBy({ target: positions, result: { ty: comparison.ty } }, (a, b, result) => {
    const [left, right] = [element(f.local(a)), element(f.local(b))];
    const own = (at: Place, isWritten: boolean): Place => (isWritten ? f.local(f.let(elem, rv.use(op.read(at)), "element")) : at);
    const [first, second] = [own(left, comparison.writes[0]), own(right, comparison.writes[1])];
    compareElements(cx, comparison, first, second, f.local(result));
    if (first !== left) f.assign(left, rv.use(op.read(first)));
    if (second !== right) f.assign(right, rv.use(op.read(second)));
  });
  const sorted = newArray(elem);
  f.forRange({ name: "i", from: f.i32(0), to: count }, (i) => push(sorted, takeFrom(cx, target(element(f.project(positions, proj.index(f.read(i))))))));
  storeElements(cx, place, sorted, content);
}

/** Gives the sorted elements back to the array, which has as many. */
function storeElements(cx: FnCx, into: Place, from: Place, content: ReturnType<typeof sameArray>): void {
  const { f } = cx;
  if (from.ty === into.ty) return f.assign(into, content === null ? rv.use(op.read(from)) : content(op.read(from)));
  const count = rtValue(cx, "seq.length", [op.read(from)], cx.shared.types.i32);
  f.forRange({ name: "i", from: f.i32(0), to: count }, (i) => {
    const at = proj.index(f.read(i));
    f.assign(f.project(into, at), rv.use(op.read(f.project(from, at))));
  });
}

// ------------------------------------------------------------------------------------
// Comparisons
// ------------------------------------------------------------------------------------

function comparisonOf(cx: FnCx, expr: HirIntrinsicExpr): Comparison {
  if (expr.args.length === 1) return textOrder(cx, elementOf(cx, cx.ty(argAt(expr, 0))));
  const callback = lowerCallback(cx, expr, 1);
  const writes = [writesParam(cx, callback, 0), writesParam(cx, callback, 1)] as const;
  return { ty: orderType(cx, expr, callback), writes, compare: (a, b, into) => runCallback(cx, callback, [target(a), target(b)], into) };
}

/** The number a comparator returns. */
function orderType({ shared }: FnCx, expr: HirIntrinsicExpr, callback: Callback): TyId {
  if (callback.kind === "inline") return callback.def.ret;
  const fn = shared.types.get(argAt(expr, 1).ty);
  return fn.kind === "fn" ? fn.ret : shared.types.i32;
}

function textOrder(cx: FnCx, elem: TyId): Comparison {
  const { types } = cx.shared;
  const { i32 } = types;
  const option = types.get(elem);
  const hasUndefined = option.kind === "option" && option.absent === "undefined";
  const inner = hasUndefined ? option.inner : elem;
  return {
    ty: i32,
    writes: [false, false],
    compare: (a, b, into) => {
      // Every value of the type is the same one.
      if (inner === types.unit || inner === types.null || inner === types.never) return cx.f.assign(into, rv.use(cx.f.i32(0)));
      const text = (of: Place) => textOf(cx, hasUndefined ? cx.f.project(of, proj.some) : of);
      const [left, right] = [text(a), text(b)];
      cx.f.assign(into, rv.rt("text.compare", [left, right], i32));
    },
  };
}

/** The text of an element as `String(value)` gives it. */
function textOf(cx: FnCx, place: Place): Operand {
  const { types } = cx.shared;
  const ty = types.get(place.ty);
  const value = op.read(place);
  if (ty.kind === "option") {
    const text = cx.slot(types.str, "text");
    const set = (of: Operand) => cx.f.assign(text, rv.use(of));
    ifPresent(cx, target(place), (payload) => set(textOf(cx, placeOf(readTarget(cx, payload)))), () => set(cx.f.str(ty.absent)));
    return op.read(text);
  }
  if (ty.kind === "str" || (ty.kind === "cap" && types.get(ty.inner).kind === "str")) return value;
  // JavaScript has one type of number: an `f32` has the digits of the double with its value.
  const isSingle = ty.kind === "float" && ty.bits === 32;
  return rtValue(cx, "text.format", [isSingle ? cx.temp(types.f64, rv.cast(value, types.f64)) : value], types.str);
}

export const SORTS = {
  "arr.sort": sort,
  "arr.toSorted": toSorted,
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
