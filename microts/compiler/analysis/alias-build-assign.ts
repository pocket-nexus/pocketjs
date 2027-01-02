// Assignments: the slot that is written, and under which condition.

import type { HirAssignExpr, HirAssignOp, HirExpr, HirLogicalOp } from "../hir/nodes.ts";
import type { LocalId, TyId } from "../support/ids.ts";
import { whenAbsent } from "./alias-build-conditions.ts";
import { consume, dialectOperation, indexValue, keyStep, lowerExpr, lowerWhile, positionNow, readCaptured } from "./alias-build-exprs.ts";
import type { Builder } from "./alias-build.ts";
import type { IndexExpr, Ref, RefStep } from "./alias-ops.ts";

export function assignment(b: Builder, expr: HirAssignExpr): Ref | null {
  const { place: target, op, value, span } = expr;
  if (target.kind === "local" && !b.holdsObjects(target.ty)) return scalarVariable(b, expr, target.local);
  const objects = b.holdsObjects(target.ty);
  const dst = targetPlace(b, target, value);
  const store = (src: Ref | null, fill: boolean): void => {
    b.emit({ kind: "store", span, dst, src, origin: "assigned", scalar: !objects, fill, init: false });
    b.mark({ kind: "assign", place: target, value: isLogical(op) || op === "set" ? value : null }, span);
  };
  if (op === "set") store(lowerExpr(b, value), false);
  else {
    for (let at = target; at.kind === "narrow"; at = at.value) b.mark({ kind: "narrow", expr: at }, at.span);
    b.emit({ kind: "read", span: target.span, place: dst });
    if (isLogical(op)) whenReplaced(b, op, target, () => store(lowerExpr(b, value), op === "coalesce" && !holdsOption(b, target.ty)));
    else {
      consume(b, value);
      store(null, false);
    }
  }
  if (!objects) return null;
  // After an append the last element is the one written, and `length` has changed.
  const steps = dst.steps.map((step): RefStep => (step.kind === "elem" && step.index.kind === "length" ? { kind: "elem", index: { kind: "unknown" } } : step));
  return { ...dst, steps: [...steps, ...stepsInside(b, target.ty, expr.ty)], exprs: [expr.id] };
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
  const set = (next: IndexExpr): void => {
    b.emit({ kind: "store", span, dst: b.local(local), src: null, origin: "assigned", scalar: true, fill: false, init: false });
    if (position && !b.closures.isPromoted(local)) b.emit({ kind: "setIndex", span, local, value: next });
    b.mark({ kind: "assign", place, value: isLogical(op) || op === "set" ? value : null }, span);
  };
  if (isLogical(op)) {
    whenReplaced(b, op, place, () => {
      consume(b, value);
      set({ kind: "unknown" });
    });
    return null;
  }
  const given = indexValue(b, value);
  consume(b, value);
  if (op === "set") set(given);
  else if ((op === "add" || op === "sub") && given.kind === "affine" && given.base === null) set({ kind: "affine", base: local, offset: op === "add" ? given.offset : -given.offset });
  else set({ kind: "unknown" });
  return null;
}
