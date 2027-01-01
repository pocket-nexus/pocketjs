// Sorting. Both forms are the statement `sortBy`, which runs a comparison on two elements.
//
// - Without a comparator the elements are compared as text, in UTF-16 code unit order: the
//   order of JavaScript for numbers too, `[10, 9].sort()` is `[10, 9]`.
// - An absent element is never given to the comparator and comes after every other one.
// - JavaScript reads the elements before the first comparison and stores them after the last
//   one. The alias analysis rejects a comparator that uses the array. Where the lowering
//   cannot see that one does not (`sourceUse` is the coarser of the two), and for a fixed
//   array, which `sortBy` does not take, a copy is sorted and stored back.

import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import type { TyId } from "../support/ids.ts";
import { target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { type Callback, lowerCallback, runCallback } from "./inline.ts";
import { argAt, arrayArg, copyOfArray, elementOf, placeOf, rtValue } from "./intrinsics-args.ts";
import { sourceUse } from "./intrinsics-source.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { withTarget } from "./targets.ts";

/** Writes the order of the elements `a` and `b` to `into`, which has the type `ty`. */
interface Comparison {
  readonly ty: TyId;
  readonly compare: (a: Place, b: Place, into: Place) => void;
}

const sort: IntrinsicLowering = (cx, expr) => {
  const { types } = cx.shared;
  const array = arrayArg(cx, expr, "name");
  const comparison = comparisonOf(cx, expr);
  withTarget(cx, array, (place) => {
    const isFixed = types.get(place.ty).kind === "fixed";
    if (!isFixed && (expr.args.length === 1 || !sourceUse(cx, expr, place).touches)) return sortPlace(cx, place, comparison);
    const ty = isFixed ? types.array(elementOf(cx, place.ty)) : place.ty;
    const sorted = placeOf(copyOfArray(cx, target(place), ty));
    sortPlace(cx, sorted, comparison);
    storeElements(cx, place, sorted);
  });
  return cx.f.unit();
};

/** The new array is no place the comparator knows. */
const toSorted: IntrinsicLowering = (cx, expr) => {
  const array = arrayArg(cx, expr, "read");
  const comparison = comparisonOf(cx, expr);
  const out = copyOfArray(cx, array, cx.ty(expr));
  sortPlace(cx, placeOf(out), comparison);
  return out;
};

function sortPlace(cx: FnCx, place: Place, { ty, compare }: Comparison): void {
  const { f } = cx;
  const { i32 } = cx.shared.types;
  const isOption = cx.shared.types.get(elementOf(cx, place.ty)).kind === "option";
  f.sortBy({ target: place, result: { ty } }, (a, b, result) => {
    const into = f.local(result);
    if (!isOption) return compare(f.local(a), f.local(b), into);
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
      f.local(a),
      () => byPresence(f.local(b), () => compare(f.local(a), f.local(b), into), () => order(-1)),
      () => byPresence(f.local(b), () => order(1), () => order(0)),
    );
  });
}

/** Gives the sorted elements back to the array, which has as many. */
function storeElements(cx: FnCx, into: Place, from: Place): void {
  const { f } = cx;
  if (from.ty === into.ty) return f.assign(into, rv.use(op.read(from)));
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
  return { ty: orderType(cx, expr, callback), compare: (a, b, into) => runCallback(cx, callback, [target(a), target(b)], into) };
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
  const isOption = option.kind === "option";
  const inner = isOption ? option.inner : elem;
  return {
    ty: i32,
    compare: (a, b, into) => {
      // Every value of the type is the same one.
      if (inner === types.unit || inner === types.never) return cx.f.assign(into, rv.use(cx.f.i32(0)));
      const text = (of: Place) => textOf(cx, isOption ? cx.f.project(of, proj.some) : of);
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
  if (ty.kind === "str" || (ty.kind === "cap" && types.get(ty.inner).kind === "str")) return value;
  // JavaScript has one type of number: an `f32` has the digits of the double with its value.
  const isSingle = ty.kind === "float" && ty.bits === 32;
  return rtValue(cx, "text.format", [isSingle ? cx.temp(types.f64, rv.cast(value, types.f64)) : value], types.str);
}

export const SORTS = {
  "arr.sort": sort,
  "arr.toSorted": toSorted,
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
