// Operations that run a callback for every element and make a value from the results.
//
// `map` and its relatives append to a new array. An element that an earlier visit removed is
// not visited. JavaScript leaves a hole at its position in the result of `map`, which reads
// as `undefined`: the result has an absent value there when its elements can be absent, and
// is shorter when they cannot.

import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import { op, rv } from "../mir/construct.ts";
import type { Operand, Place } from "../mir/nodes.ts";
import type { TyId } from "../support/ids.ts";
import { operandValue, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { lowerExpr } from "./expr.ts";
import { runCallback } from "./inline.ts";
import { argAt, elementOf, placeOf, rtValue, toI32 } from "./intrinsics-args.ts";
import { eachElement, iteratedArray, overArray, visitorOf } from "./intrinsics-loop.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { withTarget } from "./targets.ts";

const forEach: IntrinsicLowering = (cx, expr) => {
  overArray(cx, expr, (source, visitor) => eachElement(cx, visitor, source, {}, (visit) => visit.run(null)));
  return cx.f.unit();
};

const map: IntrinsicLowering = (cx, expr) => {
  const { types } = cx.shared;
  const out = cx.slot(cx.ty(expr), "out");
  const elem = elementOf(cx, out.ty);
  const option = types.get(elem);
  const absent = elem === types.unit ? cx.f.unit() : option.kind === "option" && option.absent === "undefined" ? op.none(elem) : null;
  overArray(cx, expr, (source, visitor) => {
    cx.f.assign(out, rv.rt("seq.withCapacity", [rtValue(cx, "seq.length", [op.read(source)], types.i32)], out.ty));
    eachElement(cx, visitor, source, absent === null ? {} : { removed: () => push(cx, out, absent) }, (visit) => {
      append(cx, out, elem, visit.run);
    });
  });
  return op.read(out);
};

const generate: IntrinsicLowering = (cx, expr) => {
  const { f } = cx;
  const count = cx.atom(toI32(cx, lowerExpr(cx, argAt(expr, 0))), "count");
  const { callback } = visitorOf(cx, expr);
  const out = emptyArray(cx, cx.ty(expr), count);
  f.forRange({ name: "i", from: f.i32(0), to: count }, (at) => {
    append(cx, out, elementOf(cx, out.ty), (into) => runCallback(cx, callback, [operandValue(f.unit()), target(f.local(at))], into));
  });
  return op.read(out);
};

const filter: IntrinsicLowering = (cx, expr) => {
  const out = emptyArray(cx, cx.ty(expr), cx.f.i32(0));
  overArray(cx, expr, (source, visitor) =>
    eachElement(cx, visitor, source, { keepsItem: true }, (visit) => {
      const accepted = cx.slot(cx.shared.types.bool, "accepted");
      visit.run(accepted);
      cx.f.if_(op.read(accepted), () => push(cx, out, op.read(visit.item)));
    }),
  );
  return op.read(out);
};

const flatMap: IntrinsicLowering = (cx, expr) => {
  const { f } = cx;
  const { types } = cx.shared;
  const out = emptyArray(cx, cx.ty(expr), f.i32(0));
  overArray(cx, expr, (source, visitor) => {
    eachElement(cx, visitor, source, {}, (visit) => {
      const part = cx.slot(resultType(cx, expr), "part");
      visit.run(part);
      const at = rtValue(cx, "seq.length", [op.read(out)], types.i32);
      f.eval(rv.rt("seq.splice", [op.read(out), at, f.i32(0), op.read(part)], out.ty));
    });
  });
  return op.read(out);
};

/**
 * The accumulator is a variable, which is the first parameter of an inline callback. The
 * result of a visit is complete before it is stored there.
 */
function reduce(reverse: boolean): IntrinsicLowering {
  return (cx, expr) => {
    const { f } = cx;
    const ty = cx.ty(expr);
    const source = iteratedArray(cx, expr);
    const visitor = visitorOf(cx, expr);
    const sum = f.local(f.let(ty, rv.use(lowerExpr(cx, argAt(expr, 2))), "acc"));
    withTarget(cx, source, (place) =>
      eachElement(cx, visitor, place, { reverse }, (visit) => {
        if (ty === cx.shared.types.unit) return visit.run(null, target(sum));
        if (!cx.shared.tys.isAggregate(ty)) return visit.run(sum, target(sum));
        const next = cx.slot(ty, "next");
        visit.run(next, target(sum));
        f.assign(sum, rv.use(op.read(next)));
      }),
    );
    return op.read(sum);
  };
}

// ------------------------------------------------------------------------------------
// The new array
// ------------------------------------------------------------------------------------

function emptyArray(cx: FnCx, ty: TyId, capacity: Operand): Place {
  return placeOf(rtValue(cx, "seq.withCapacity", [capacity], ty));
}

/** Appends the result of a callback. A result without a value, of type `void`, is the constant. */
function append(cx: FnCx, out: Place, elem: TyId, run: (into: Place | null) => void): void {
  const { types } = cx.shared;
  if (elem === types.unit) {
    run(null);
    return push(cx, out, cx.f.unit());
  }
  const value = cx.slot(elem, "value");
  run(value);
  push(cx, out, op.read(value));
}

function push(cx: FnCx, out: Place, value: Operand): void {
  cx.f.eval(rv.rt("seq.push", [op.read(out), value], cx.shared.types.unit));
}

/** The type of what the callback returns, which for `flatMap` is an array of any form. */
function resultType(cx: FnCx, expr: HirIntrinsicExpr): TyId {
  const { types, closures, tys, program } = cx.shared;
  const callee = closures.callback(expr.id, 1);
  const [first] = closures.targets(callee);
  const def = first === undefined ? null : program.defs.get(first);
  if (def?.kind === "fn") return tys.ty(def.ret, closures.classesAt({ kind: "result", fn: def.id }));
  const fn = types.get(argAt(expr, 1).ty);
  return fn.kind === "fn" ? fn.ret : cx.ty(expr);
}

export const TRANSFORMATIONS = {
  "arr.map": map,
  "arr.filter": filter,
  "arr.forEach": forEach,
  "arr.reduce": reduce(false),
  "arr.reduceRight": reduce(true),
  "arr.generate": generate,
  "arr.flatMap": flatMap,
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
