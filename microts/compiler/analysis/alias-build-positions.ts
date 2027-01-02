// Integer expressions as positions in arrays and as keys.
//
// A position is a variable, a constant, the length of an array, or one of these plus a
// constant. An integer that is stored in a field, in a module-level variable or in a cell is read
// into a temporary that nothing assigns, so a position made from it stays what it was when it was
// read. The state knows which of these temporaries have one value (`alias-slot-numbers.ts`).

import type { HirExpr, HirIndexExpr } from "../hir/nodes.ts";
import { bug } from "../support/assert.ts";
import { mayWrite } from "./alias-build-exprs.ts";
import type { Builder } from "./alias-build.ts";
import type { BoundOp, IndexExpr, Ref, RefStep } from "./alias-ops.ts";

const UNKNOWN: IndexExpr = { kind: "unknown" };

/** The position an integer expression, which has been evaluated, stands for; unknown for what is stored in a slot. Emits nothing. */
export function indexValue(b: Builder, expr: HirExpr): IndexExpr {
  return positionOf(b, expr, () => UNKNOWN);
}

/** The position an integer expression, which has been evaluated, stands for from now on. */
export function valueNow(b: Builder, expr: HirExpr): IndexExpr {
  return positionOf(b, expr, (slot) => snapshot(b, slot, expr));
}

/** As `valueNow`, for a position that is in use as such. */
export function elementNow(b: Builder, expr: HirExpr): IndexExpr {
  const value = valueNow(b, expr);
  return value.kind === "unknown" ? { kind: "computed" } : value;
}

function positionOf(b: Builder, expr: HirExpr, stored: (slot: Ref) => IndexExpr): IndexExpr {
  switch (expr.kind) {
    case "literal":
      return expr.value.kind === "int" ? { kind: "affine", base: null, offset: Number(expr.value.value) } : UNKNOWN;
    case "enumLit":
      return { kind: "affine", base: null, offset: expr.variant };
    case "local":
    case "global":
    case "field": {
      if (!b.isPosition(expr.ty)) return UNKNOWN;
      if (expr.kind === "local" && !b.closures.isPromoted(expr.local)) return { kind: "affine", base: expr.local, offset: 0 };
      const slot = numberSlot(b, expr);
      return slot === null ? UNKNOWN : stored(slot);
    }
    case "coerce":
      return expr.how === "int-widen" ? positionOf(b, expr.value, stored) : UNKNOWN;
    case "binary": {
      if (expr.op !== "add" && expr.op !== "sub") return UNKNOWN;
      // The left operand was evaluated before the right one assigned a variable of it.
      const left = mayWrite(expr.right) && expr.left.kind !== "literal" ? UNKNOWN : positionOf(b, expr.left, stored);
      const right = positionOf(b, expr.right, stored);
      if (right.kind === "affine" && right.base === null) return moved(left, expr.op === "add" ? right.offset : -right.offset);
      return expr.op === "add" && left.kind === "affine" && left.base === null ? moved(right, left.offset) : UNKNOWN;
    }
    // The expression has been evaluated, so its value is what the place holds: `xs[++i]`, `xs[i += 2]`.
    case "assign":
      return positionOf(b, expr.place, stored);
    // `i++` keeps the value from before the assignment in a variable of its own.
    case "seq":
      return positionOf(b, expr.value, stored);
    case "intrinsic": {
      if (expr.op === "arr.findIndex" || expr.op === "arr.findLastIndex" || expr.op === "arr.indexOf") return { kind: "least", value: -1 };
      const [array] = expr.args;
      const place = expr.op === "arr.length" && array !== undefined ? plainPlace(b, array) : null;
      return place === null ? UNKNOWN : { kind: "length", array: place, offset: 0 };
    }
    default:
      // Any other integer is computed from values that no later operation is compared with.
      return UNKNOWN;
  }
}

/**
 * The slot of an integer whose reads can be told apart by the writes between them: a field of a
 * variable, through fields only, a module-level variable or a cell. An element is none: its
 * slot depends on a position itself.
 */
export function numberSlot(b: Builder, expr: HirExpr): Ref | null {
  if (!b.isPosition(expr.ty)) return null;
  let at = expr;
  while (at.kind === "field" || (at.kind === "narrow" && at !== expr) || (at.kind === "coerce" && at !== expr && at.how === "newtype-unwrap")) at = at.kind === "field" ? at.object : at.value;
  if (at.kind !== "global" && at.kind !== "local") return null;
  return at === expr && at.kind === "local" && !b.closures.isPromoted(at.local) ? null : plainPlace(b, expr);
}

/** The integer a place holds now. */
export function snapshot(b: Builder, place: Ref, { ty, span }: HirExpr): IndexExpr {
  const local = b.temporary(ty);
  b.emit({ kind: "snapshot", span, local, place });
  return { kind: "affine", base: local, offset: 0 };
}

/** The value an integer expression has now, for a use after code that can assign its variable. */
export function settled(b: Builder, value: IndexExpr, { ty, span }: HirExpr): IndexExpr {
  const now = b.temporary(ty);
  b.emit({ kind: "setIndex", span, local: now, value });
  return { kind: "affine", base: now, offset: 0 };
}

/** The position of an element that is used after `later` ran: a variable of it may have changed. */
export function positionNow(b: Builder, index: HirExpr, later: HirExpr): IndexExpr {
  const value = elementNow(b, index);
  if ((value.kind !== "affine" && value.kind !== "length") || (value.kind === "affine" && value.base === null) || !mayWrite(later)) return value;
  return settled(b, value, index);
}

export function moved(index: IndexExpr, by: number): IndexExpr {
  return index.kind === "affine" || index.kind === "length" ? { ...index, offset: index.offset + by } : UNKNOWN;
}

export function keyStep(b: Builder, key: HirExpr, position: (b: Builder, key: HirExpr) => IndexExpr = elementNow): RefStep {
  if (key.kind === "enumLit") return { kind: "field", name: String(b.types.enumDef(key.def).variants[key.variant] ?? bug("an enum literal has no variant")) };
  return { kind: "keyed", key: position(b, key) };
}

/**
 * The array has an element at the position: it is not below 0. With `xs[i + 1]` the sum is not
 * below 0, and it has not wrapped around, since the smallest numbers are all below 0.
 */
export function presentElement(b: Builder, { index, span }: HirIndexExpr): BoundOp | null {
  const at = indexValue(b, index);
  return at.kind === "affine" && at.base !== null ? { kind: "bound", span, local: at.base, bound: { kind: "least", value: -at.offset } } : null;
}

/** The place an expression names, when its evaluation has no effect. Emits nothing. */
function plainPlace(b: Builder, expr: HirExpr): Ref | null {
  const extend = (object: HirExpr, step: RefStep): Ref | null => {
    const place = plainPlace(b, object);
    return place === null ? null : { ...place, steps: [...place.steps, step] };
  };
  switch (expr.kind) {
    case "local":
      return b.local(expr.local);
    case "global":
      return b.refTo(b.paths.roots.global(expr.def));
    case "field":
      return extend(expr.object, { kind: "field", name: expr.name });
    case "tupleField":
      return extend(expr.object, { kind: "tupleField", index: expr.index });
    case "index":
      return extend(expr.object, { kind: "elem", index: indexValue(b, expr.index) });
    case "narrow":
      return expr.how === "some" || expr.how === "variant" ? plainPlace(b, expr.value) : null;
    case "coerce":
      return expr.how === "newtype-unwrap" ? plainPlace(b, expr.value) : null;
    default:
      // A new value, or a place whose evaluation has an effect.
      return null;
  }
}
