/**
 * Assignments. The target is evaluated first and once: its indices and keys are in locals
 * before the value is evaluated. An operator reads the target before the value as well.
 *
 * The result is a function that gives what the assignment stands for as an expression: the
 * target after the write. A statement does not call it, so nothing is read for it.
 */

import type { HirAssignExpr, HirExpr, HirIndexExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { MirBinaryOp, Operand, Place, Rvalue } from "../mir/nodes.ts";
import { operandType, placesOverlap } from "../mir/place.ts";
import { bug, unreachable } from "../support/assert.ts";
import { expectKind } from "../types/ty.ts";
import { type Arg, type OptionalTarget, type PlaceRef, type Target, target } from "./binding.ts";
import { convert } from "./coerce-convert.ts";
import { placeOfValue } from "./coerce-parts.ts";
import type { FnCx } from "./context.ts";
import { isChangedBy, lowerExpr, lowerInto } from "./expr.ts";
import { displayable } from "./expr-text.ts";
import { holdAcross, holdOwner } from "./notes.ts";
import { lengthOf, lowerObject, lowerPlace, positionOf } from "./place.ts";
import { hasValue, ifPresent, not } from "./place-option.ts";
import { projectTarget, readTarget, withTarget } from "./targets.ts";

/** What an assignment stands for after it ran. */
export type Assigned = () => Arg;

export function lowerAssign(cx: FnCx, expr: HirAssignExpr): Assigned {
  const { place, op: operator, value } = expr;
  /** The target belongs to the object that is there before the value is evaluated. */
  const located = (): PlaceRef => holdOwner(cx, lowerPlace(cx, place), [value]);
  switch (operator) {
    case "set":
      return place.kind === "index" && cx.shared.types.get(cx.ty(place.object)).kind !== "fixed" ? setElement(cx, place, value) : set(cx, located(), value);
    case "and":
    case "or": {
      const to = present(located());
      const old = readTarget(cx, to);
      cx.f.if_(operator === "and" ? old : not(cx, old), () => store(cx, to, value));
      return () => to;
    }
    case "coalesce":
      return fill(cx, located(), value);
    case "concat":
      return append(cx, present(located()), value);
    case "add":
    case "sub":
    case "mul":
    case "div":
    case "rem":
    case "bitAnd":
    case "bitOr":
    case "bitXor":
    case "shl":
    case "shr":
    case "ushr":
      return update(cx, present(located()), operator, value);
    default:
      return unreachable(operator, "assignment operator");
  }
}

function present(ref: PlaceRef): Target {
  return ref.kind === "target" ? ref : bug("an operator on an optional location without a narrowing");
}

/** Evaluates the value and stores it. */
function store(cx: FnCx, to: Target, value: HirExpr): void {
  if (to.steps.length === 0) return lowerInto(cx, value, to.base);
  const given = lowerExpr(cx, value);
  withTarget(cx, to, (at) => cx.f.assign(at, rv.use(given)));
}

function set(cx: FnCx, to: PlaceRef, value: HirExpr): Assigned {
  if (to.kind === "target") store(cx, to, value);
  else storeOption(cx, to, lowerExpr(cx, value));
  return () => to;
}

/** Stores an option in a location that is a flag and a payload. */
function storeOption(cx: FnCx, to: OptionalTarget, value: Operand): void {
  const { f } = cx;
  const flag = flagOf(to);
  if (value.kind === "const") return f.assign(flag, rv.use(f.bool(false)));
  ifPresent(
    cx,
    target(placeOfValue(cx, value)),
    (payload) => fillPayload(cx, to, readTarget(cx, payload)),
    () => f.assign(flag, rv.use(f.bool(false))),
  );
}

function fillPayload(cx: FnCx, to: OptionalTarget, value: Operand): void {
  const flag = flagOf(to);
  withTarget(cx, to.payload, (at) => cx.f.assign(at, rv.use(value)));
  cx.f.assign(flag, rv.use(cx.f.bool(true)));
}

function flagOf({ present: flag, stored }: OptionalTarget): Place {
  if (!stored || flag.kind === "const") return bug("an assignment to a variable that names part of another object");
  return flag.place;
}

// ------------------------------------------------------------------------------------
// Operators
// ------------------------------------------------------------------------------------

function update(cx: FnCx, to: Target, operator: MirBinaryOp, value: HirExpr): Assigned {
  const old = isChangedBy(cx, to, [value]) ? cx.keep(readTarget(cx, to)) : null;
  const given = lowerExpr(cx, value);
  withTarget(cx, to, (at) => cx.f.assign(at, rv.binary(operator, old ?? op.read(at), given)));
  return () => to;
}

/** `text += value`. The text grows in place unless the value can change it first. */
function append(cx: FnCx, to: Target, value: HirExpr): Assigned {
  const { f } = cx;
  const { str, unit } = cx.shared.types;
  const old = isChangedBy(cx, to, [value]) ? cx.keep(readTarget(cx, to)) : null;
  const given = displayable(cx, lowerExpr(cx, value));
  const run = (at: Place): void => {
    if (old !== null) return f.assign(at, rv.rt("text.format", [old, given], str));
    // `s += s`: the operation reads its operands while it writes the text.
    const isTarget = given.kind !== "const" && placesOverlap(resolved(cx, given.place), resolved(cx, at));
    f.eval(rv.rt("text.append", [op.read(at), isTarget ? cx.temp(operandType(given), rv.use(given)) : given], unit));
  };
  withTarget(cx, to, run);
  return () => to;
}

/** The place with each reference local replaced by what it names. */
function resolved(cx: FnCx, place: Place): Place {
  const origin = place.base.kind === "local" ? cx.aliasOf(place.base.local) : null;
  if (origin === null) return place;
  const named = resolved(cx, origin.base);
  return { base: named.base, proj: [...named.proj, ...place.proj], ty: place.ty };
}

/**
 * `place ??= value`. The value has the type of the place, or is what every option around it
 * holds: the result of the assignment is the location inside those options then.
 */
function fill(cx: FnCx, to: PlaceRef, value: HirExpr): Assigned {
  const { f } = cx;
  const { types } = cx.shared;
  const { inner } = expectKind(types.get(to.ty), "option");
  const isPayload = types.get(cx.ty(value)).kind !== "option";
  const write = (): void => {
    if (to.kind === "optional") return isPayload ? fillPayload(cx, to, convert(cx, lowerExpr(cx, value), inner)) : storeOption(cx, to, lowerExpr(cx, value));
    if (!isPayload) return store(cx, to, value);
    const given = convert(cx, lowerExpr(cx, value), inner);
    withTarget(cx, to, (at) => f.assign(at, rv.some(at.ty, given)));
  };
  const isNested = types.get(inner).kind === "option";
  if (isNested) f.if_(not(cx, hasValue(cx, to)), write);
  else ifPresent(cx, to, null, write);
  if (!isPayload) return () => to;
  return () => {
    const payload = to.kind === "optional" ? to.payload : projectTarget(cx, to, proj.some);
    return isNested ? projectTarget(cx, payload, proj.some) : payload;
  };
}

// ------------------------------------------------------------------------------------
// Elements
// ------------------------------------------------------------------------------------

/**
 * `xs[i] = value` on an array that can grow. The length decides when the value is there: an
 * index inside the array replaces an element, the index after the last one appends, and
 * every other index is a trap. The value leaves its place in the code that replaces an
 * element where the alias analysis allows it there alone.
 */
function setElement(cx: FnCx, place: HirIndexExpr, value: HirExpr): Assigned {
  const { f } = cx;
  const { types } = cx.shared;
  const array = holdAcross(cx, lowerObject(cx, place.object), [place.index, value]);
  const index = cx.atom(lowerExpr(cx, place.index), "index");
  const given = lowerExpr(cx, value);
  const { facts } = cx.shared.tys;
  // A value in a local is moved by the ownership pass, and a type without a default value has nothing to leave in the place.
  const isTaken = cx.shared.alias.read(value.id) === "takeToReplace" && given.kind === "read" && given.place.proj.length > 0 && facts.defaultable(given.place.ty) && !facts.copy(given.place.ty);
  const position = positionOf(cx, index);
  const length = lengthOf(cx, array, operandType(position));
  const compare = (operator: MirBinaryOp): Rvalue => rv.binary(operator, position, length);
  withTarget(cx, array, (at) =>
    f.if_(
      cx.temp(types.bool, compare("lt")),
      () => f.assign(f.project(at, proj.index(index)), isTaken ? rv.take(given.place) : rv.use(given)),
      () =>
        f.if_(
          cx.temp(types.bool, compare("eq")),
          () => f.eval(rv.rt("seq.push", [op.read(at), given], types.unit)),
          () => f.trap("index-out-of-range"),
        ),
    ),
  );
  return () => projectTarget(cx, array, proj.index(index));
}
