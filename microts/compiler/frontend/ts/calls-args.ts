// The arguments of a call as the source writes them, and as the callee takes them.
import ts from "typescript";
import type { HirArrayPart, HirExpr, HirStmt } from "../../hir/nodes.ts";
import type { TyId } from "../../support/ids.ts";
import { absentValue, canBe } from "./absence.ts";
import { coerceTo } from "./coerce.ts";
import type { FnContext } from "./context.ts";
import { check, synth } from "./dispatch.ts";
import { atSequence, isError, isInert } from "./exprs-kit.ts";
import { readElement } from "./members.ts";
import { readerOf, runsCode } from "./reread.ts";

export interface Arguments {
  /** The types of the parameters, without that of a receiver. */
  readonly params: readonly TyId[];
  /** Whether the last parameter collects the arguments that remain. */
  readonly hasRest: boolean;
}

/** One argument, or one element of a tuple that is spread over several parameters. */
export interface Slot {
  /** The position of its parameter. */
  readonly param: number;
  /** "item" and "spread" are parts of the array a rest parameter takes. */
  readonly part: "value" | "item" | "spread";
  readonly node: ts.Expression;
  /** Set for an element of a spread tuple. */
  readonly value: HirExpr | null;
  /** What stores the tuple, for its first element: it runs after the arguments to the left. */
  readonly before: readonly HirStmt[];
}

/** Whether the last parameter of the signature is `...rest` with an array type. The elements of a tuple are parameters of their own. */
export function hasRest(cx: FnContext, signature: ts.Signature | undefined): boolean {
  const last = signature?.parameters.at(-1);
  const declaration = last?.valueDeclaration;
  if (last === undefined || declaration === undefined || !ts.isParameter(declaration) || declaration.dotDotDotToken === undefined) return false;
  return !cx.checker.isTupleType(cx.checker.getTypeOfSymbol(last));
}

/** Assigns the arguments to the parameters. Null after a report. */
export function slotsOf(cx: FnContext, args: readonly ts.Expression[], { params, hasRest: rest }: Arguments, at: ts.Node): readonly Slot[] | null {
  const { types } = cx;
  const restAt = rest ? params.length - 1 : params.length;
  const slots: Slot[] = [];
  let next = 0;
  const add = (node: ts.Expression, value: HirExpr | null, before: readonly HirStmt[] = []): void => {
    slots.push({ param: Math.min(next, restAt), part: next < restAt ? "value" : "item", node, value, before });
    next++;
  };
  for (const arg of args) {
    if (!ts.isSpreadElement(arg)) {
      add(arg, null);
      continue;
    }
    if (next >= restAt && rest) {
      slots.push({ param: restAt, part: "spread", node: arg.expression, value: null, before: [] });
      continue;
    }
    const tuple = atSequence(cx, synth(cx, arg.expression));
    if (isError(cx, tuple)) return null;
    const ty = types.get(tuple.ty);
    const length = ty.kind === "fixed" ? ty.len : ty.kind === "tuple" ? ty.elems.length : null;
    if (length === null) {
      cx.unsupported(arg, "a spread of an array with any number of elements over single parameters", "pass the elements, or declare the last parameter as `...rest`");
      return null;
    }
    if (length === 0 && !isInert(tuple)) {
      cx.unsupported(arg, "a spread of a call that yields an empty tuple", "call the function in a statement of its own");
      return null;
    }
    const { stmts, value: read } = cx.collect(() => readerOf(cx, tuple, !args.some(runsCode)));
    for (let position = 0; position < length; position++) add(arg.expression, readElement(cx, read(), position, arg), position === 0 ? stmts : []);
  }
  const extra = slots.find(({ param }) => param >= params.length);
  // The type of the rest parameter was reported.
  if (extra !== undefined && params.at(-1) === types.error) return null;
  // A function that is called with more arguments than it has parameters is an error of the checker.
  if (extra !== undefined) {
    cx.unsupported(at, "a call with more arguments than the function has parameters");
    return null;
  }
  return slots;
}

/** The type an argument has to have: that of its parameter, or of an element of the rest array. */
export function patternOf(cx: FnContext, { param, part }: Slot, params: readonly TyId[]): TyId {
  const ty = params[param] ?? cx.types.error;
  return part === "item" ? (cx.types.elementType(ty) ?? cx.types.error) : ty;
}

/** Lowers every argument at its type. Null when one of them was reported. */
export function lowerSlots(cx: FnContext, slots: readonly Slot[], typeOf: (slot: Slot) => TyId): readonly HirExpr[] | null {
  const values = slots.map((slot) => {
    const ty = typeOf(slot);
    return slot.value === null ? check(cx, slot.node, ty) : coerceTo(cx, slot.value, ty, slot.node);
  });
  return values.some((value) => isError(cx, value)) ? null : values;
}

/** The values of a call, each evaluated once. `first` is the callee or the receiver. */
export interface Passed {
  readonly first: HirExpr | null;
  readonly values: readonly HirExpr[];
}

/**
 * The values with what the slots need before them. Where a slot has statements, every
 * value to its left is stored first, so that the source order stays. Runs inside
 * `cx.sequence`.
 */
export function inOrder(cx: FnContext, slots: readonly Slot[], { first, values }: Passed): Passed {
  const last = slots.findLastIndex(({ before }) => before.length > 0);
  if (last < 0) return { first, values };
  const hold = (value: HirExpr): HirExpr => (value.kind === "literal" ? value : readerOf(cx, value, false)());
  const held = first === null ? null : hold(first);
  return {
    first: held,
    values: values.map((value, i) => {
      for (const stmt of slots[i]?.before ?? []) cx.emit(stmt);
      return i < last ? hold(value) : value;
    }),
  };
}

/** One expression per parameter: an omitted argument is absent, and the rest is one array. */
export function assemble(cx: FnContext, { params, hasRest: rest }: Arguments, slots: readonly Slot[], values: readonly HirExpr[], at: ts.Node): readonly HirExpr[] | null {
  const { types, hir } = cx;
  const span = cx.span(at);
  const out: HirExpr[] = [];
  for (const [i, param] of params.entries()) {
    const given = slots.flatMap((slot, position) => (slot.param === i ? [{ slot, value: values[position] }] : []));
    if (rest && i === params.length - 1) {
      const elem = types.elementType(param) ?? types.error;
      const parts = given.flatMap(({ slot, value }): HirArrayPart[] => {
        if (value === undefined) return [];
        return [slot.part === "spread" ? { kind: "spread", value } : { kind: "item", value }];
      });
      out.push(hir.expr("array", { parts }, types.array(elem), span));
      continue;
    }
    const value = given[0]?.value;
    if (value !== undefined) out.push(value);
    else if (canBe(cx, param, "undefined")) out.push(absentValue(cx, "undefined", param, span));
    // The type of the parameter was reported.
    else if (param === types.error) return null;

    else {
      cx.unsupported(at, "a call without an argument the function needs");
      return null;
    }
  }
  return out.some((value) => isError(cx, value)) ? null : out;
}
