// Assignments: the slot that is written, and under which condition.

import type { HirAssignExpr, HirAssignOp, HirExpr, HirLogicalOp } from "../hir/nodes.ts";
import type { LocalId, TyId } from "../support/ids.ts";
import { whenAbsent } from "./alias-build-conditions.ts";
import { consume, dialectOperation, lowerExpr, lowerWhile, readCaptured } from "./alias-build-exprs.ts";
import { keyStep, moved, numberSlot, positionNow, snapshot, valueNow } from "./alias-build-positions.ts";
import type { Builder } from "./alias-build.ts";
import type { IndexExpr, Ref, RefStep } from "./alias-ops.ts";

const UNKNOWN: IndexExpr = { kind: "unknown" };

export function assignment(b: Builder, expr: HirAssignExpr): Ref | null {
  const { place: target, op, value, span } = expr;
  if (target.kind === "local" && !b.holdsObjects(target.ty)) return scalarVariable(b, expr, target.local);
  const objects = b.holdsObjects(target.ty);
  const dst = targetPlace(b, target, value);
  const isNumber = numberSlot(b, target) !== null;
  const store = (src: Ref | null, fill: boolean, number: IndexExpr = UNKNOWN): void => {
    b.emit({ kind: "store", span, dst, src, origin: "assigned", scalar: !objects, fill, init: false, ...(isNumber ? { number } : {}) });
    b.mark({ kind: "assign", place: target, value: isLogical(op) || op === "set" ? value : null }, span);
  };
  if (op === "set") {
    const src = lowerExpr(b, value);
    store(src, false, isNumber ? valueNow(b, value) : UNKNOWN);
  }
  else {
    for (let at = target; at.kind === "narrow"; at = at.value) b.mark({ kind: "narrow", expr: at }, at.span);
    b.emit({ kind: "read", span: target.span, place: dst });
    if (isLogical(op)) whenReplaced(b, op, target, () => store(lowerExpr(b, value), op === "coalesce" && !holdsOption(b, target.ty)));
    else {
      consume(b, value);
      const by = isNumber ? addedBy(b, op, value) : null;
      store(null, false, by === null ? UNKNOWN : moved(snapshot(b, dst, target), by));
    }
  }
  if (!objects) return null;
  // After an append the last element is the one written, and `length` has changed.
  const steps = dst.steps.map((step): RefStep => (step.kind === "elem" && step.index.kind === "length" ? { kind: "elem", index: { kind: "unknown" } } : step));
  return { ...dst, steps: [...steps, ...stepsInside(b, target.ty, expr.ty)], exprs: [expr.id] };
}

/** The constant that an assignment with an operator adds; null for any other change. */
function addedBy(b: Builder, op: HirAssignOp, value: HirExpr): number | null {
  const given = op === "add" || op === "sub" ? valueNow(b, value) : UNKNOWN;
  return given.kind !== "affine" || given.base !== null ? null : op === "add" ? given.offset : -given.offset;
}

/** `place ??= value` stands for what the options around the value hold. */
function stepsInside(b: Builder, place: TyId, result: TyId): readonly RefStep[] {
  const option = b.types.get(place);
  return place === result || option.kind !== "option" ? [] : [{ kind: "some" }, ...stepsInside(b, option.inner, result)];
}

/** Whether the payload of the option is an option: `null` in it is a value the place holds, which the store replaces. */
function holdsOption(b: Builder, ty: TyId): boolean {
  const option = b.types.get(ty);
  return option.kind === "option" && b.types.get(option.inner).kind === "option";
}

function isLogical(op: HirAssignOp): op is HirLogicalOp {
  return op === "coalesce" || op === "and" || op === "or";
}

/** `place ??= …`, `place ||= …` and `place &&= …` store only for some values of the place. */
function whenReplaced(b: Builder, op: HirLogicalOp, place: HirExpr, store: () => void): void {
  if (op === "coalesce") return whenAbsent(b, place, store, () => {});
  const test = (holds: boolean): void => b.mark({ kind: "test", cond: place, holds }, place.span);
  b.branch(
    () => {
      test(op === "and");
      store();
    },
    () => test(op === "or"),
  );
}

/** The slot an assignment writes. The object around it is named before the value is evaluated. */
function targetPlace(b: Builder, target: HirExpr, value: HirExpr): Ref {
  const around = (object: HirExpr, step: RefStep): Ref => {
    const ref = lowerWhile(b, object, [value]);
    return { root: ref.root, steps: [...ref.steps, step], lifted: false, conversion: "none", exprs: [] };
  };
  switch (target.kind) {
    case "local":
      return b.local(target.local);
    case "global":
      return b.refTo(b.paths.roots.global(target.def));
    case "field":
      return around(target.object, { kind: "field", name: target.name });
    case "tupleField":
      return around(target.object, { kind: "tupleField", index: target.index });
    case "index": {
      const object = lowerWhile(b, target.object, [target.index, value]);
      consume(b, target.index);
      return { root: object.root, steps: [...object.steps, { kind: "elem", index: positionNow(b, target.index, value) }], lifted: false, conversion: "none", exprs: [] };
    }
    case "keyedField": {
      const object = lowerWhile(b, target.object, [target.key, value]);
      consume(b, target.key);
      return { root: object.root, steps: [...object.steps, keyStep(b, target.key, (_, key) => positionNow(b, key, value))], lifted: false, conversion: "none", exprs: [] };
    }
    case "narrow":
      return targetPlace(b, target.value, value);
    default:
      // A cell of a dialect.
      dialectOperation(b, target);
      return b.refTo(b.paths.roots.opaque);
  }
}

function scalarVariable(b: Builder, { op, value, span, place }: HirAssignExpr, local: LocalId): null {
  const position = b.isPosition(place.ty);
  if (op !== "set") readCaptured(b, local, place.span);
  const isCell = b.closures.isPromoted(local);
  const set = (next: IndexExpr): void => {
    b.emit({ kind: "store", span, dst: b.local(local), src: null, origin: "assigned", scalar: true, fill: false, init: false, ...(position && isCell ? { number: next } : {}) });
    if (position && !isCell) b.emit({ kind: "setIndex", span, local, value: next });
    b.mark({ kind: "assign", place, value: isLogical(op) || op === "set" ? value : null }, span);
  };
  if (isLogical(op)) {
    whenReplaced(b, op, place, () => {
      consume(b, value);
      set(UNKNOWN);
    });
    return null;
  }
  consume(b, value);
  const by = position ? addedBy(b, op, value) : null;
  if (op === "set") set(position ? valueNow(b, value) : UNKNOWN);
  else if (by === null) set(UNKNOWN);
  else set(moved(isCell ? snapshot(b, b.local(local), place) : { kind: "affine", base: local, offset: 0 }, by));
  return null;
}
