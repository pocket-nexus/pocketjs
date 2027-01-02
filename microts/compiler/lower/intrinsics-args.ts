// The arguments of intrinsics, and runtime operations on them.
//
// An argument that is an array or an object is a location: the operation reads or writes the
// place it has in the source. Every other argument is a value. A location with a run-time
// key gives one copy of the operation per property (`withTarget`).

import { INTRINSICS, type IntrinsicInfo } from "../hir/intrinsics.ts";
import type { HirExpr, HirIntrinsicExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand, Place, Projection, Rvalue } from "../mir/nodes.ts";
import { operandType, placesOverlap } from "../mir/place.ts";
import { type RtOp, rtParamMode } from "../mir/rtops.ts";
import { bug } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import { type Arg, operandValue, plainPlace, type Target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { keepAcross, lowerExpr } from "./expr.ts";
import type { IntrinsicLowering } from "./intrinsics.ts";
import { holdAcross, making } from "./notes.ts";
import { lowerObject, lowerReadObject, placeFor, type PlaceUse } from "./place.ts";
import { valueOf, withTarget } from "./targets.ts";

/** The end of a range that has none in the source: the largest `i32`. */
const END = 2 ** 31 - 1;

/** The argument at a position; the verifier of HIR has checked the number of arguments. */
export function argAt(expr: HirIntrinsicExpr, index: number): HirExpr {
  return expr.args[index] ?? bug(`the intrinsic "${expr.op}" has no argument ${index}`);
}

/**
 * Evaluates arguments from left to right. `place` says which ones are passed as locations; of
 * those, one that is not an aggregate is a value. A value a later argument can change is
 * kept in a temporary.
 */
export function lowerArgs(cx: FnCx, { op: name, args }: HirIntrinsicExpr, place: (index: number) => boolean): readonly Arg[] {
  const { mutates }: IntrinsicInfo = INTRINSICS[name];
  return args.map((expr, i) => {
    if (place(i) && cx.shared.tys.isAggregate(cx.ty(expr))) {
      const ref = holdAcross(cx, placeFor(cx, expr, mutates.includes(i) ? "name" : "read"), args.slice(i + 1));
      return ref.kind === "target" ? ref : operandValue(valueOf(cx, ref));
    }
    return operandValue(keepAcross(cx, lowerExpr(cx, expr), args.slice(i + 1)));
  });
}

/** What an operation does with its array: reads it, or needs its location for a write or for a result that names an element. */
export function arrayArg(cx: FnCx, expr: HirIntrinsicExpr, use: PlaceUse): Target {
  const array = argAt(expr, 0);
  return holdAcross(cx, use === "name" ? lowerObject(cx, array) : lowerReadObject(cx, array), expr.args.slice(1));
}

/** The type of the elements of an array. */
export function elementOf(cx: FnCx, ty: TyId): TyId {
  return cx.shared.types.elementType(ty) ?? bug("an array operation on a value that is no array");
}

// ------------------------------------------------------------------------------------
// Runtime operations
// ------------------------------------------------------------------------------------

/**
 * The value `make` computes from arguments. The unit constant when it has the type unit.
 * `make` runs once per property that a run-time key in an argument can name.
 */
export function compute(cx: FnCx, args: readonly Arg[], ty: TyId, make: (operands: readonly Operand[]) => Rvalue): Operand {
  const { f } = cx;
  if (ty === cx.shared.types.unit) {
    withOperands(cx, args, (operands) => f.eval(make(operands)));
    return f.unit();
  }
  if (args.some((arg) => arg.kind === "target" && plainPlace(arg) === null)) {
    const result = cx.slot(ty);
    withOperands(cx, args, (operands) => f.assign(result, make(operands)));
    return op.read(result);
  }
  let result: Operand | null = null;
  withOperands(cx, args, (operands) => {
    result = cx.temp(ty, make(operands));
  });
  return result ?? bug("arguments without a run-time key give one case");
}

/** Runs `use` with every argument as an operand. A location is a `read` of its place. */
export function withOperands(cx: FnCx, args: readonly Arg[], use: (operands: readonly Operand[]) => void): void {
  const next = (from: number, done: readonly Operand[]): void => {
    const arg = args[from];
    if (arg === undefined) return use(done);
    if (arg.kind !== "target") return next(from + 1, [...done, valueOf(cx, arg)]);
    withTarget(cx, arg, (place) => next(from + 1, [...done, op.read(place)]));
  };
  next(0, []);
}

/** A runtime operation on arguments. */
export function runtimeOp(cx: FnCx, name: RtOp, args: readonly Arg[], ty: TyId, annotate: (value: Rvalue) => Rvalue = (value) => value): Operand {
  return compute(cx, args, ty, (operands) => annotate(rv.rt(name, apart(cx, name, operands), ty)));
}

/** A runtime operation on operands. */
export function rtValue(cx: FnCx, name: RtOp, args: readonly Operand[], ty: TyId): Operand {
  return runtimeOp(cx, name, args.map(operandValue), ty);
}

/**
 * The operands of an operation in which none that is lent can be part of the place that is
 * written: `xs.fill(xs[0])` reads the element before the first write.
 */
function apart(cx: FnCx, name: RtOp, operands: readonly Operand[]): readonly Operand[] {
  const [first] = operands;
  if (first?.kind !== "read" || rtParamMode(name, 0) !== "mut") return operands;
  const written = resolved(cx, first.place);
  return operands.map((operand, i) => {
    if (i === 0 || operand.kind !== "read" || rtParamMode(name, i) !== "ref" || !placesOverlap(resolved(cx, operand.place), written)) return operand;
    return cx.temp(operand.place.ty, rv.use(operand));
  });
}

/**
 * The place with each reference local replaced by what it names. It is for comparisons
 * (`placesOverlap`) and not for code: its type is that of `place`, and a part that a run-time
 * key selects is a step of its own kind, which overlaps with every other one.
 */
export function resolved(cx: FnCx, place: Place): Place {
  let at = place;
  while (at.base.kind === "local") {
    const origin = cx.aliasOf(at.base.local);
    if (origin === null) return at;
    const named = plainPlace(origin) ?? { ...origin.base, proj: [...origin.base.proj, proj.inner] };
    at = { base: named.base, proj: [...named.proj, ...at.proj], ty: at.ty };
  }
  return at;
}

/** An element at a position that is not known, for comparisons: the operand is no constant, so it can equal every other one. */
export function anyElement(array: Place): Projection {
  return proj.index(op.read(array));
}

/**
 * An intrinsic that is one runtime operation with the same operands. `rest` gives the
 * operands of the optional positions; those the source has an argument for are not used.
 */
export function direct(name: RtOp, rest: (cx: FnCx) => readonly Operand[] = () => [], annotate: (cx: FnCx, value: Rvalue) => Rvalue = (_, value) => value): IntrinsicLowering {
  return (cx, expr) => {
    const given = lowerArgs(cx, expr, (i) => isLent(name, i));
    const missing = arityOf(name) - given.length;
    const omitted = missing === 0 ? [] : rest(cx).slice(-missing);
    return runtimeOp(cx, name, [...given, ...omitted.map(operandValue)], cx.ty(expr), (value) => annotate(cx, value));
  };
}

function isLent(name: RtOp, index: number): boolean {
  const mode = rtParamMode(name, index);
  return mode === "ref" || mode === "mut";
}

/** The number of operands of an operation with a fixed number. */
function arityOf(name: RtOp): number {
  let count = 0;
  while (rtParamMode(name, count) !== null) count++;
  return count;
}

// ------------------------------------------------------------------------------------
// Values
// ------------------------------------------------------------------------------------

/** The constant that ends an open range. */
export function end(cx: FnCx): Operand {
  return cx.f.i32(END);
}

/**
 * An integer as an `i32`. One outside the range becomes the nearest value: as a position it
 * is outside every array either way.
 */
export function toI32(cx: FnCx, value: Operand): Operand {
  const { i32 } = cx.shared.types;
  const ty = operandType(value);
  if (ty === i32) return value;
  if (value.kind === "const") {
    if (value.value.kind !== "int") return bug("a position is an integer");
    const { value: given } = value.value;
    return op.int(given > BigInt(END) ? END : given < BigInt(-END - 1) ? -END - 1 : given, i32);
  }
  const kind = cx.shared.types.get(ty);
  const isNarrow = kind.kind === "int" && kind.bits < 32;
  if (isNarrow) return cx.temp(i32, rv.cast(value, i32));
  const isSigned = kind.kind === "int" && kind.signed;
  const upper = rtValue(cx, "num.min", [value, op.int(END, ty)], ty);
  const within = isSigned ? rtValue(cx, "num.max", [upper, op.int(-END - 1, ty)], ty) : upper;
  return cx.temp(i32, rv.cast(within, i32));
}

/** A value for an operation that takes ownership, or stores a copy: the array is a new one. */
export function copyOfArray(cx: FnCx, from: Target, ty: TyId): Operand {
  if (from.ty === ty) return compute(cx, [from], ty, ([array]) => making(cx, rv.use(array ?? bug("a copy of nothing")), "array"));
  return runtimeOp(cx, "seq.slice", [from, operandValue(cx.f.i32(0)), operandValue(end(cx))], ty);
}

/** The place of an operand that is held in a local. */
export function placeOf(operand: Operand): Place {
  return operand.kind === "read" ? operand.place : bug("the value is not in a local");
}
