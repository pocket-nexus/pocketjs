// Optional chains, `base?.rest`, as a location and as a value.
//
// The rest is evaluated only where the base is present. As a location the chain is absent
// together with the base, and the indices the rest evaluates are values of every path: a
// local outside the branch holds each, with the default of its type where the base is absent.

import type { HirExpr, HirOptChainExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { MirBlock, Operand, Place, Projection } from "../mir/nodes.ts";
import { operandType } from "../mir/place.ts";
import { bug } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import { operandValue, type PlaceRef, type Target, target, type TargetStep } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { lowerEffect, lowerExpr, lowerInto } from "./expr.ts";
import { holdAcross } from "./notes.ts";
import { lowerPlace, lowerReadPlace, placeFor, type PlaceUse } from "./place.ts";
import { ifPresent } from "./place-option.ts";
import { canWrite } from "./place-writes.ts";
import { knownPresence, optionalOf, projectTarget, readTarget, refOf, valueOf } from "./targets.ts";
import { unsupported } from "./unsupported.ts";

/** Evaluates a chain. `into` has the type of the node; null when the value is not used. */
export function lowerChainInto(cx: FnCx, expr: HirOptChainExpr, into: Place | null): void {
  const { f } = cx;
  const base = baseOf(cx, expr, "read");
  const present = (payload: Target): void => {
    bindBinder(cx, expr.binder, payload, expr.body);
    if (into === null) return lowerEffect(cx, expr.body);
    if (cx.ty(expr.body) === into.ty) return lowerInto(cx, expr.body, into);
    f.assign(into, rv.some(into.ty, lowerExpr(cx, expr.body)));
  };
  ifPresent(cx, base, present, into === null ? null : () => f.assign(into, rv.use(op.none(into.ty))));
}

/** The location a chain names. */
export function lowerChainPlace(cx: FnCx, expr: HirOptChainExpr, use: PlaceUse): PlaceRef {
  const { f } = cx;
  const { types } = cx.shared;
  const ty = cx.ty(expr);
  if (!cx.shared.tys.isAggregate(ty)) return refOf(cx, operandValue(lowerExpr(cx, expr)));
  // Where the rest admits `undefined`, its absent value is the absent value of the chain.
  const lifts = cx.ty(expr.body) !== ty;
  const base = holdAcross(cx, optionalOf(cx, baseOf(cx, expr, use)), [expr.body]);
  cx.bind(expr.binder, base.payload);
  if (knownPresence(base) === true) {
    const named = placeFor(cx, expr.body, use);
    if (!lifts) return named;
    return named.kind === "target" ? { ...base, ty, payload: named, stored: false } : refOf(cx, operandValue(cx.temp(ty, rv.some(ty, valueOf(cx, named)))));
  }
  // The rest is lowered before its branch is written: what it leaves decides the form.
  const firstInside = f.fn.locals.length;
  const results: PlaceRef[] = [];
  const body = f.collect(() => void results.push(placeFor(cx, expr.body, use)));
  const [named = bug("the rest of a chain is lowered")] = results;
  const payload = named.kind === "optional" ? named.payload : named;
  // An optional location that is present as a whole is an option in an option, which no storage holds.
  if (isInside(payload.base, firstInside) || (lifts && named.kind === "optional")) return newValue(cx, expr, use, { present: base.present, body, named });
  if (lifts && body.stmts.length === 0) return { ...base, ty, payload, stored: false };

  const moved = new Map<number, { readonly from: Operand; readonly to: Place }>();
  const outside = (operand: Operand): Operand => {
    if (operand.kind !== "read" || !isInside(operand.place, firstInside)) return operand;
    const local = operand.place.base.kind === "local" ? operand.place.base.local : bug("an index is a local");
    const known = moved.get(local) ?? { from: operand, to: cx.slot(operandType(operand), "index") };
    moved.set(local, known);
    return op.read(known.to);
  };
  const at = withOperands(payload, outside);
  const present = cx.slot(types.bool, "present");
  const isHere = lifts ? f.bool(true) : named.kind === "optional" ? named.present : null;
  const inside = f.collect(() => {
    f.push(...body.stmts);
    for (const { from, to } of moved.values()) f.assign(to, rv.use(from));
    f.assign(present, rv.use(isHere ?? optionalOf(cx, named).present));
  });
  f.if_(
    base.present,
    () => f.push(...inside.stmts),
    () => {
      f.assign(present, rv.use(f.bool(false)));
      for (const { to } of moved.values()) f.assign(to, rv.rt("val.default", [], to.ty));
    },
  );
  const found = isHere === null ? projectTarget(cx, at, proj.some) : at;
  return { kind: "optional", ty, present: op.read(present), payload: found, stored: false };
}

interface Chain {
  /** Whether the base is present. */
  readonly present: Operand;
  /** What the rest evaluates before it names its result. */
  readonly body: MirBlock;
  readonly named: PlaceRef;
}

/** The chain makes an object: its value is stored in a local, which the chain names. */
function newValue(cx: FnCx, expr: HirOptChainExpr, use: PlaceUse, { present, body, named }: Chain): PlaceRef {
  const { f } = cx;
  const { base } = (named.kind === "optional" ? named.payload : named).base;
  if (use === "name" && base.kind === "local" && cx.aliasOf(base.local) !== null) return unsupported("a name that is declared inside an optional chain and used outside it");
  const value = cx.slot(cx.ty(expr));
  f.if_(
    present,
    () => {
      f.push(...body.stmts);
      const held = valueOf(cx, named);
      f.assign(value, operandType(held) === value.ty ? rv.use(held) : rv.some(value.ty, held));
    },
    () => f.assign(value, rv.use(op.none(value.ty))),
  );
  return target(value);
}

function baseOf(cx: FnCx, { base }: HirOptChainExpr, use: PlaceUse): PlaceRef {
  return use === "name" ? lowerPlace(cx, base) : lowerReadPlace(cx, base);
}

/** Whether a place starts at a local that was made after `first`. */
function isInside({ base }: Place, first: number): boolean {
  return base.kind === "local" && base.local >= first;
}

/** The location with its indices and keys replaced. */
function withOperands(at: Target, map: (operand: Operand) => Operand): Target {
  const projection = (step: Projection): Projection => (step.kind === "index" ? proj.index(map(step.index)) : step);
  const root = at.base.proj.some(({ kind }) => kind === "index") ? { ...at.base, proj: at.base.proj.map(projection) } : at.base;
  const steps = at.steps.map((step): TargetStep => (step.kind === "key" ? { ...step, key: map(step.key) } : step.kind === "proj" ? { kind: "proj", proj: projection(step.proj) } : step));
  return { ...at, base: root, steps };
}

/**
 * Gives the variable of a chain its meaning: the payload of the base. The variable has a
 * value of its own when the rest can change the payload before it reads the variable.
 */
function bindBinder(cx: FnCx, binder: LocalId, payload: Target, rest: HirExpr): void {
  const isName = cx.shared.alias.local(binder).kind === "alias" || !canWrite(cx, { exprs: [rest], own: binder }, payload);
  if (isName) return cx.bind(binder, holdAcross(cx, payload, [rest]));
  cx.declare(binder, rv.use(readTarget(cx, payload)));
}
