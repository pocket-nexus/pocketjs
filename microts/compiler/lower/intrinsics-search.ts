// Operations that look for an element: `at`, `find`, `findIndex` and their forms from the
// end, `some` and `every`.
//
// `at`, `find` and `findLast` give an element of the array. Where the source uses the result
// as a value it is the element as it was visited. Where the source names the object
// (`const p = ps.find(f)`), the position is searched, and the result is the location of the
// element at that position when there is one (`searchPlace`).

import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import { bug } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { type OptionalTarget, operandValue, type PlaceRef, plainPlace, type Target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { lowerExpr } from "./expr.ts";
import { argAt, arrayArg, elementOf, runtimeOp, toI32 } from "./intrinsics-args.ts";
import { eachElement, iteratedArray, overArray, visitorOf } from "./intrinsics-loop.ts";
import { sourceUse } from "./intrinsics-source.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { laterNote } from "./notes.ts";
import type { PlaceUse } from "./place.ts";
import { optionalOf, projectTarget, refOf, withTarget } from "./targets.ts";
import { describeNode, unsupported } from "./unsupported.ts";

// ------------------------------------------------------------------------------------
// Positions
// ------------------------------------------------------------------------------------

/**
 * A position given as an index that counts from the end when it is negative. `at` is a
 * constant or a local; it is a position of the array where `inside` is true.
 */
export function positionIn(cx: FnCx, array: Target, index: Operand): { readonly at: Operand; readonly inside: Operand } {
  const { f } = cx;
  const { i32, u32, bool } = cx.shared.types;
  const given = cx.atom(toI32(cx, index), "at");
  const length = runtimeOp(cx, "seq.length", [array], i32);
  if (given.kind === "const") {
    const offset = given.value.kind === "int" ? Number(given.value.value) : bug("an index is an integer");
    if (offset >= 0) return { at: given, inside: cx.temp(bool, rv.binary("lt", given, length)) };
    return { at: cx.temp(i32, rv.binary("add", length, given)), inside: cx.temp(bool, rv.binary("ge", length, f.i32(-offset))) };
  }
  const local = cx.slot(i32, "at");
  // Nothing assigns the local after this, so it can be an index as it is.
  const at = op.read(local);
  f.if_(
    cx.temp(bool, rv.binary("lt", given, f.i32(0))),
    () => f.assign(local, rv.binary("add", given, length)),
    () => f.assign(local, rv.use(given)),
  );
  // A negative number is a large one without its sign: one comparison tests both bounds.
  const unsigned = (value: Operand) => cx.temp(u32, rv.cast(value, u32));
  return { at, inside: cx.temp(bool, rv.binary("lt", unsigned(at), unsigned(length))) };
}

/**
 * The element at a position when `inside` holds. An element that is `undefined` gives an
 * absent location, as a position without an element does. An element that is `null` is there.
 */
function elementAt(cx: FnCx, array: Target, at: Operand, inside: Operand): OptionalTarget {
  const element = projectTarget(cx, array, proj.index(at));
  const ty = cx.shared.types.option(element.ty);
  if (ty !== element.ty) return { kind: "optional", ty, present: inside, payload: element, stored: false };
  const present = cx.slot(cx.shared.types.bool, "present");
  cx.f.if_(
    inside,
    () => cx.f.assign(present, rv.use(optionalOf(cx, element).present)),
    () => cx.f.assign(present, rv.use(cx.f.bool(false))),
  );
  return { kind: "optional", ty, present: op.read(present), payload: projectTarget(cx, element, proj.some), stored: false };
}

/** The value of an element at a position, absent when `inside` does not hold. */
function elementValue(cx: FnCx, array: Target, at: Operand, inside: Operand, ty: TyId): Operand {
  const { types } = cx.shared;
  if (ty === types.unit) return cx.f.unit();
  const element = projectTarget(cx, array, proj.index(at));
  const value = cx.slot(ty);
  cx.f.if_(
    inside,
    () => withTarget(cx, element, (place) => cx.f.assign(value, place.ty === ty ? rv.use(op.read(place)) : rv.some(ty, op.read(place)))),
    () => cx.f.assign(value, rv.use(op.none(ty))),
  );
  return op.read(value);
}

// ------------------------------------------------------------------------------------
// at
// ------------------------------------------------------------------------------------

function atPosition(cx: FnCx, expr: HirIntrinsicExpr, use: PlaceUse) {
  const array = arrayArg(cx, expr, use);
  return { array, ...positionIn(cx, array, lowerExpr(cx, argAt(expr, 1))) };
}

const at: IntrinsicLowering = (cx, expr) => {
  const position = atPosition(cx, expr, "read");
  return elementValue(cx, position.array, position.at, position.inside, cx.ty(expr));
};

// ------------------------------------------------------------------------------------
// Searches
// ------------------------------------------------------------------------------------

/** The position of the first element, in the direction of the search, that the callback accepts; -1 when there is none. */
function search(cx: FnCx, expr: HirIntrinsicExpr, array: Target, reverse: boolean, accept: (item: Place) => void = () => {}): Operand {
  const { f } = cx;
  const { i32 } = cx.shared.types;
  const visitor = visitorOf(cx, expr);
  const found = f.local(f.let(i32, rv.use(f.i32(-1)), "found"));
  withTarget(cx, array, (source) =>
    eachElement(cx, visitor, source, { reverse, indexed: true }, (visit) => {
      whenAccepted(cx, visit.run, () => {
        f.assign(found, rv.use(visit.index));
        accept(visit.item);
        visit.leave();
      });
    }),
  );
  return op.read(found);
}

/** Runs a callback that returns a bool and continues when it returned true. */
function whenAccepted(cx: FnCx, run: (into: Place) => void, then: () => void, otherwise?: () => void): void {
  const accepted = cx.slot(cx.shared.types.bool, "accepted");
  run(accepted);
  cx.f.if_(op.read(accepted), then, otherwise);
}

function findIndex(reverse: boolean): IntrinsicLowering {
  return (cx, expr) => search(cx, expr, iteratedArray(cx, expr), reverse);
}

function find(reverse: boolean): IntrinsicLowering {
  return (cx, expr) => {
    const ty = cx.ty(expr);
    const { f } = cx;
    const isUnit = ty === cx.shared.types.unit;
    const found = isUnit ? null : f.local(f.let(ty, rv.use(op.none(ty)), "found"));
    overArray(cx, expr, (source, visitor) =>
      eachElement(cx, visitor, source, { reverse, keepsItem: true }, (visit) => {
        whenAccepted(cx, visit.run, () => {
          const item = op.read(visit.item);
          if (found !== null) f.assign(found, visit.item.ty === ty ? rv.use(item) : rv.some(ty, item));
          visit.leave();
        });
      }),
    );
    return found === null ? f.unit() : op.read(found);
  };
}

function findPlace(cx: FnCx, expr: HirIntrinsicExpr, reverse: boolean): PlaceRef {
  const array = arrayArg(cx, expr, "name");
  const place = plainPlace(array);
  // The element can be at another position after the callback, or nowhere.
  if (place !== null && sourceUse(cx, expr, place).replaces) return unsupported(`the location of the result of ${describeNode(expr)} whose callback removes, moves or replaces elements`, expr.span);
  const element = laterNote(cx);
  const found = search(cx, expr, array, reverse, element?.set);
  const position = cx.atom(found, "at");
  const inside = cx.temp(cx.shared.types.bool, rv.binary("ge", position, cx.f.i32(0)));
  const ref = elementAt(cx, array, position, inside);
  return element === null ? ref : element.as(ref);
}

/** `some` and `every` stop at the first element with the result `stopAt`. */
function quantifier(stopAt: boolean): IntrinsicLowering {
  return (cx, expr) => {
    const { f } = cx;
    const result = f.local(f.let(cx.shared.types.bool, rv.use(f.bool(!stopAt)), "result"));
    overArray(cx, expr, (source, visitor) =>
      eachElement(cx, visitor, source, {}, (visit) => {
        const stop = () => {
          f.assign(result, rv.use(f.bool(stopAt)));
          visit.leave();
        };
        whenAccepted(cx, visit.run, stopAt ? stop : () => {}, stopAt ? undefined : stop);
      }),
    );
    return op.read(result);
  };
}

/** Whether the elements are objects, which the result names and does not copy. */
function sharesElement(cx: FnCx, expr: HirIntrinsicExpr): boolean {
  const [array] = expr.args;
  return array !== undefined && cx.shared.tys.isAggregate(elementOf(cx, cx.ty(array)));
}

/** The location of the element that `at`, `find` or `findLast` gives. One that is no object is a value, in a local. */
export function searchPlace(cx: FnCx, expr: HirIntrinsicExpr): PlaceRef {
  const isObject = sharesElement(cx, expr);
  switch (expr.op) {
    case "arr.at": {
      if (!isObject) return refOf(cx, operandValue(at(cx, expr)));
      const position = atPosition(cx, expr, "name");
      return elementAt(cx, position.array, position.at, position.inside);
    }
    case "arr.find":
    case "arr.findLast": {
      const reverse = expr.op === "arr.findLast";
      return isObject ? findPlace(cx, expr, reverse) : refOf(cx, operandValue(find(reverse)(cx, expr)));
    }
    default:
      return bug(`the intrinsic "${expr.op}" gives no element`);
  }
}

export const SEARCHES = {
  "arr.at": at,
  "arr.find": find(false),
  "arr.findLast": find(true),
  "arr.findIndex": findIndex(false),
  "arr.findLastIndex": findIndex(true),
  "arr.some": quantifier(true),
  "arr.every": quantifier(false),
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
