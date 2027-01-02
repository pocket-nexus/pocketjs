// Arrays: the operations without a callback. Those that read an array borrow its place and
// those that change it write there; an operation that gives a new array copies the elements.

import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place, Projection } from "../mir/nodes.ts";
import { placesOverlap } from "../mir/place.ts";
import type { RtOp } from "../mir/rtops.ts";
import { bug } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { isInteger } from "../types/ty.ts";
import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import { type Arg, operandValue } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { arrayArg, copyOfArray, direct, elementOf, end, lowerArgs, placeOf, resolved, rtValue, runtimeOp, toI32, withOperands } from "./intrinsics-args.ts";
import { positionIn } from "./intrinsics-search.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { making } from "./notes.ts";

/** `xs.slice()` is a copy of the array. */
const slice: IntrinsicLowering = (cx, expr) => {
  if (expr.args.length === 1) return copyOfArray(cx, arrayArg(cx, expr, "read"), cx.ty(expr));
  return sliceOf(cx, expr);
};
const sliceOf = direct("seq.slice", (cx) => [end(cx)]);

const toReversed: IntrinsicLowering = (cx, expr) => {
  const out = copyOfArray(cx, arrayArg(cx, expr, "read"), cx.ty(expr));
  rtValue(cx, "seq.reverse", [out], cx.shared.types.unit);
  return out;
};

/** `xs.with(i, v)`. A negative index counts from the end; one outside the array stops the program, as JavaScript throws. */
const withElement: IntrinsicLowering = (cx, expr) => {
  const { f } = cx;
  const [array, index, value] = lowerArgs(cx, expr, (i) => i !== 1);
  if (array?.kind !== "target" || index?.kind !== "operand" || value === undefined) return bug("the arguments of with()");
  const { at, inside } = positionIn(cx, array, index.operand);
  f.if_(inside, () => {}, () => f.trap("index-out-of-range"));
  const out = copyOfArray(cx, array, cx.ty(expr));
  withOperands(cx, [value], ([stored = bug("an element without a value")]) => f.assign(f.project(placeOf(out), proj.index(at)), rv.use(stored)));
  return out;
};

/** The library stores a copy of the value at each position. `Array.fill` stores the value itself. */
function fills(name: RtOp): IntrinsicLowering {
  return direct(name, undefined, (cx, value) => making(cx, value, "deep"));
}

/** `new Array(count).fill(value)`. A negative count stops the program, as JavaScript throws. */
const filledShared: IntrinsicLowering = (cx, expr) => {
  const { f } = cx;
  const [count, value] = lowerArgs(cx, expr, (i) => i === 1);
  if (count?.kind !== "operand" || value === undefined) return bug("the arguments of fill()");
  const length = cx.atom(toI32(cx, count.operand), "count");
  const isConstant = length.kind === "const" && length.value.kind === "int" && length.value.value >= 0n;
  if (!isConstant) f.if_(cx.temp(cx.shared.types.bool, rv.binary("lt", length, f.i32(0))), () => f.trap("throw", f.str("Invalid array length")), () => {});
  return runtimeOp(cx, "seq.filled", [operandValue(length), value], cx.ty(expr));
};

// ------------------------------------------------------------------------------------
// In place
// ------------------------------------------------------------------------------------

/** `push` and `unshift`: the new length where the source uses it. */
function adds(name: RtOp): IntrinsicLowering {
  return (cx, expr) => {
    const { types } = cx.shared;
    const args = inPlace(cx, expr);
    runtimeOp(cx, name, args, types.unit);
    return cx.ty(expr) === types.unit ? cx.f.unit() : runtimeOp(cx, "seq.length", args.slice(0, 1), types.i32);
  };
}

/** The arguments of an operation on the place at position 0. */
function inPlace(cx: FnCx, expr: HirIntrinsicExpr): readonly Arg[] {
  return lowerArgs(cx, expr, (i) => i === 0);
}

/**
 * `copyRange` and `copyRect`. The source can be the target: the elements written are those
 * from before the operation, which an operation of its own does. Where the two can be one
 * array and need not be, such as two rows of one table, the source is copied first.
 */
function copies(name: RtOp, within: RtOp, sourceAt: number): IntrinsicLowering {
  return (cx, expr) => {
    const { types } = cx.shared;
    const skipAt = name === "seq.copyRange" ? 5 : 8;
    const given = lowerArgs(cx, expr, (i) => i === 0 || i === sourceAt);
    withOperands(cx, given, (operands) => {
      const target = placeOf(operands[0] ?? bug("a copy has a target"));
      const source = operands[sourceAt] ?? bug("a copy has a source");
      const skip = skipped(cx, operands[skipAt] ?? null, types.option(elementOf(cx, target.ty)));
      const rest = operands.slice(0, skipAt);
      const relation = source.kind === "read" ? relate(cx, target, source.place) : "apart";
      if (relation === "same") return void rtValue(cx, within, [...rest.filter((_, i) => i !== sourceAt), skip], types.unit);
      const from = relation === "apart" ? source : cx.temp(placeOf(source).ty, rv.use(source));
      rtValue(cx, name, [...rest.map((operand, i) => (i === sourceAt ? from : operand)), skip], types.unit);
    });
    return cx.f.unit();
  };
}

/** The value of the elements that are left out, as an option. */
function skipped(cx: FnCx, given: Operand | null, ty: TyId): Operand {
  if (given === null) return op.none(ty);
  return (given.kind === "const" ? given.ty : given.place.ty) === ty ? given : cx.temp(ty, rv.some(ty, given));
}

/** Whether two places are one in every execution, in none, or perhaps. */
function relate(cx: FnCx, a: Place, b: Place): "same" | "apart" | "perhaps" {
  const [left, right] = [resolved(cx, a), resolved(cx, b)];
  if (!placesOverlap(left, right)) return "apart";
  return isOnePlace(cx, left, right) ? "same" : "perhaps";
}

/** Whether two places that overlap select the same part in every execution. */
function isOnePlace(cx: FnCx, a: Place, b: Place): boolean {
  if (a.base.kind === "cell" && b.base.kind === "cell" && !isOneValue(cx, a.base.instance, b.base.instance)) return false;
  return a.proj.length === b.proj.length && a.proj.every((step, i) => isOneStep(cx, step, b.proj[i]));
}

/** Names that overlap are equal. */
function isOneStep(cx: FnCx, a: Projection, b: Projection | undefined): boolean {
  if (a.kind === "index") return b?.kind === "index" && isOneValue(cx, a.index, b.index);
  return a.kind === b?.kind && (a.kind === "field" || a.kind === "tupleField" || a.kind === "some");
}

/** Two operands of places that overlap: equal constants, or one local. */
function isOneValue(cx: FnCx, a: Operand, b: Operand): boolean {
  if (a.kind === "const" || b.kind === "const") return a.kind === b.kind;
  const [left, right] = [a.place, b.place];
  // The unknown element of `anyElement` is no integer.
  if (!isInteger(cx.shared.types.get(left.ty)) || left.proj.length > 0 || right.proj.length > 0) return false;
  return left.base.kind === "local" && right.base.kind === "local" && left.base.local === right.base.local;
}

export const SEQUENCES = {
  "arr.length": direct("seq.length"),
  "arr.includes": direct("seq.includes"),
  "arr.indexOf": direct("seq.indexOf"),
  "arr.lastIndexOf": direct("seq.lastIndexOf"),
  "arr.slice": slice,
  "arr.concat": direct("seq.concat"),
  "arr.join": direct("seq.join", (cx) => [cx.f.str(",")]),
  "arr.toReversed": toReversed,
  "arr.with": withElement,
  "arr.flat": direct("seq.flat"),
  "arr.filled": fills("seq.filled"),
  "arr.filledShared": filledShared,
  "arr.push": adds("seq.push"),
  "arr.pop": direct("seq.pop"),
  "arr.shift": direct("seq.shift"),
  "arr.unshift": adds("seq.unshift"),
  "arr.insert": direct("seq.insert"),
  "arr.removeAt": direct("seq.removeAt"),
  "arr.removeRange": direct("seq.removeRange"),
  "arr.splice": direct("seq.splice"),
  "arr.clear": direct("seq.clear"),
  "arr.truncate": direct("seq.truncate"),
  "arr.reverse": direct("seq.reverse"),
  "arr.fillRange": fills("seq.fillRange"),
  "arr.fillRangeShared": direct("seq.fillRange"),
  "arr.copyRange": copies("seq.copyRange", "seq.copyRangeWithin", 2),
  "arr.fillRect": fills("seq.fillRect"),
  "arr.copyRect": copies("seq.copyRect", "seq.copyRectWithin", 3),
} as const satisfies Readonly<Record<string, IntrinsicLowering>>;
