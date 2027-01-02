// The loop of an intrinsic that runs a callback for every element.
//
// The forms, for `xs.forEach(f)`:
//
//   the callback does not write xs        for item in xs { f(item) }
//   it does                               let n = length(xs)
//                                         for i in 0..n { if i < length(xs) { f(xs[i]) } }
//
// The second form is what JavaScript does: the number of visits is the length at the start,
// an element is read when its visit begins, and one that was removed before is left out.
// A loop from the last element to the first has the second form, without the test when the
// callback does not write xs: a `forEach` of MIR has one direction.
//
// An element that is an object is passed as its place, so that a write through the parameter
// reaches the array; a parameter that needs a value of its own takes a copy (`inline.ts`).

import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Binding, Operand, Place } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { LabelId, MirLocalId, TyId } from "../support/ids.ts";
import { type Arg, operandValue, type Target, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { type Callback, lowerCallback, runCallback } from "./inline.ts";
import { anyElement, arrayArg, elementOf, rtValue } from "./intrinsics-args.ts";
import { callbackShape, type SourceUse, sourceUse } from "./intrinsics-source.ts";
import { hold } from "./notes.ts";
import { withTarget } from "./targets.ts";
import { describeNode, unsupported } from "./unsupported.ts";

/** The callback of an intrinsic after its evaluation, with what is known about it. */
export interface Visitor {
  readonly expr: HirIntrinsicExpr;
  readonly callback: Callback;
  /** The position of the element among the arguments; the index and the array follow it. */
  readonly first: number;
}

/** One visit of an element. */
export interface Visit {
  /** The element, in its place or in a local. */
  readonly item: Place;
  /** The position of the element; only for a loop that asked for it. */
  readonly index: Operand;
  /** Runs the callback. `leading` are the arguments before the element; the result goes to `into`. */
  run(into: Place | null, ...leading: readonly Arg[]): void;
  /** Leaves the loop. */
  leave(): void;
}

export interface LoopOptions {
  /** From the last element to the first. */
  readonly reverse?: boolean;
  /** `visit` uses the position of the element. */
  readonly indexed?: boolean;
  /** `visit` uses the element after it ran the callback. */
  readonly keepsItem?: boolean;
  /** What happens in place of the visit of an element that was removed. */
  readonly removed?: () => void;
}

/** Evaluates the callback at position 1. */
export function visitorOf(cx: FnCx, expr: HirIntrinsicExpr): Visitor {
  return { expr, callback: lowerCallback(cx, expr, 1), first: callbackShape(expr).elements[0] ?? 0 };
}

/**
 * The array of an intrinsic and the loop over it. `body` gets the place of the array and runs
 * once per property that a run-time key in the array can name.
 */
export function overArray(cx: FnCx, expr: HirIntrinsicExpr, body: (source: Place, visitor: Visitor) => void): void {
  const source = iteratedArray(cx, expr);
  const visitor = visitorOf(cx, expr);
  withTarget(cx, source, (place) => body(place, visitor));
}

/** The array a callback visits. Its location is needed when the callback writes through what it gets. */
export function iteratedArray(cx: FnCx, expr: HirIntrinsicExpr): Target {
  const { closures, program, alias } = cx.shared;
  const { elements, array } = callbackShape(expr);
  const isWritten = closures.targets(closures.callback(expr.id, 1)).some((id) => {
    const def = program.defs.get(id);
    return def.kind === "fn" && def.params.some((_, i) => (elements.includes(i) || i === array) && alias.paramMode(id, i) === "mut");
  });
  return arrayArg(cx, expr, isWritten ? "name" : "read");
}

/** Runs `visit` for every element of the array at `source`. */
export function eachElement(cx: FnCx, visitor: Visitor, source: Place, options: LoopOptions, visit: (at: Visit) => void): void {
  const { expr } = visitor;
  const use = sourceUse(cx, expr, source);
  const element = elementForm(cx, visitor, elementOf(cx, source.ty), use, options);
  if (isLoopStatement(use, element, options)) return loopOverElements(cx, visitor, source, element, options, visit);
  return loopOverIndices(cx, visitor, hold(cx, target(source)).base, element, { ...options, tested: use.writes }, visit);
}

/** A "mut" element is the only way to the array while the loop statement runs. */
function isLoopStatement(use: SourceUse, element: Binding, { reverse = false }: LoopOptions): boolean {
  return !reverse && !use.writes && !(element === "mut" && use.touches);
}

// ------------------------------------------------------------------------------------
// The two forms
// ------------------------------------------------------------------------------------

function loopOverElements(cx: FnCx, visitor: Visitor, source: Place, binding: Binding, { indexed = false }: LoopOptions, visit: (at: Visit) => void): void {
  const { f } = cx;
  const names = argumentNames(cx, visitor);
  const index = indexed || argumentCount(visitor) > visitor.first + 1 ? { index: { name: names.index, ty: cx.shared.types.i32 } } : {};
  f.forEach({ item: names.item, binding, source: op.read(source), ...index }, (item, at, label) => {
    if (binding !== "value") cx.recordAlias(item, target(at === null ? someElement(cx, source) : f.project(source, proj.index(f.read(at)))));
    visit(visitOf(cx, visitor, source, f.local(item), at, label));
  });
}

function loopOverIndices(
  cx: FnCx,
  visitor: Visitor,
  source: Place,
  binding: Binding,
  { reverse = false, removed, tested }: LoopOptions & { readonly tested: boolean },
  visit: (at: Visit) => void,
): void {
  const { f } = cx;
  const { i32, bool } = cx.shared.types;
  const names = argumentNames(cx, visitor);
  const count = rtValue(cx, "seq.length", [op.read(source)], i32);
  f.forRange({ name: names.index, from: f.i32(0), to: count, reverse }, (at, label) => {
    const element = f.project(source, proj.index(f.read(at)));
    const visitHere = () => {
      const item = binding === "value" ? placeOfLocal(cx, element, names.item) : cx.alias(element, binding === "mut", names.item).base;
      visit(visitOf(cx, visitor, source, item, at, label));
    };
    if (!tested) return visitHere();
    const present = cx.temp(bool, rv.binary("lt", f.read(at), rtValue(cx, "seq.length", [op.read(source)], i32)));
    f.if_(present, visitHere, removed);
  });
}

/** What an element without a known position names. Code never uses it: a callback cannot return from the function around it. */
function someElement(cx: FnCx, source: Place): Place {
  return { base: source.base, proj: [...source.proj, anyElement(source)], ty: elementOf(cx, source.ty) };
}

function placeOfLocal({ f }: FnCx, from: Place, name: string): Place {
  return f.local(f.let(from.ty, rv.use(op.read(from)), name));
}

function visitOf(cx: FnCx, visitor: Visitor, source: Place, item: Place, index: MirLocalId | null, label: LabelId): Visit {
  const { f } = cx;
  const position = index === null ? null : f.read(index);
  return {
    item,
    get index() {
      return position ?? bug("the position of an element is used in a loop that did not ask for it");
    },
    run: (into, ...leading) => {
      // Without a position the callback takes the element alone.
      const given = position === null ? [target(item)] : [target(item), operandValue(position), target(source)];
      runCallback(cx, visitor.callback, [...leading, ...given], into);
    },
    leave: () => f.break_(label),
  };
}

// ------------------------------------------------------------------------------------
// Arguments of the callback
// ------------------------------------------------------------------------------------

function argumentCount({ callback }: Visitor): number {
  switch (callback.kind) {
    case "inline":
      return callback.def.params.length;
    case "direct":
    case "class":
      return callback.params;
    default:
      return unreachable(callback, "callback");
  }
}

/**
 * How the loop holds an element.
 *
 * An object stays in the array, unless the alias analysis gave the parameter a value of its
 * own: the element can be removed while the callback uses it. An operation that gives the
 * element as its result after the callback ran keeps the object in the same case.
 *
 * A string stays in the array as long as the callback does not change the array.
 */
function elementForm(cx: FnCx, { expr, callback, first }: Visitor, elem: TyId, use: SourceUse, { keepsItem = false }: LoopOptions): Binding {
  const { tys, alias } = cx.shared;
  if (!tys.isAggregate(elem)) return use.writes || tys.facts.copy(elem) ? "value" : "ref";
  const param = callback.kind === "inline" ? callback.def.params[first] : undefined;
  if (param !== undefined && alias.local(param.local).kind === "owned") return "value";
  const isWritten = writesParam(cx, callback, first);
  if (!keepsItem || !use.replaces) return isWritten ? "mut" : "ref";
  // The write belongs to the element, and the result to the object it was.
  return isWritten ? unsupported(`a callback of ${describeNode(expr)} that changes both its element and the array`, expr.span) : "value";
}

/** Whether the callback writes through the parameter at a position. */
export function writesParam(cx: FnCx, callback: Callback, index: number): boolean {
  const { alias, closures, program } = cx.shared;
  switch (callback.kind) {
    case "inline": {
      const param = callback.def.params[index];
      if (param === undefined) return false;
      const naming = alias.local(param.local);
      return naming.kind === "alias" && naming.written;
    }
    case "direct":
      return index < callback.params && alias.paramMode(callback.fn.def, index) === "mut";
    case "class":
      return index < callback.params && closures.classes.get(callback.class).members.some(({ def }) => program.defs.get(def).kind === "fn" && alias.paramMode(def, index) === "mut");
    default:
      return unreachable(callback, "callback");
  }
}

/** The names of the element and the index in the printed program: those the lambda has for them. */
function argumentNames(cx: FnCx, { callback, first }: Visitor): { readonly item: string; readonly index: string } {
  const params = callback.kind === "inline" ? callback.def.params : [];
  const nameOf = (at: number, other: string) => {
    const param = params[at];
    return param === undefined ? other : cx.shared.program.locals.get(param.local).name;
  };
  return { item: nameOf(first, "item"), index: nameOf(first + 1, "i") };
}
