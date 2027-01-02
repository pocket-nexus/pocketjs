/**
 * Calls of MIR functions whose parameters follow the conventions of `ParamAbi`.
 *
 * A "mut" parameter needs a place. Where the place depends on a run-time key, or an
 * optional argument has no storage when it is absent, the call is written once per case:
 *
 *   if present { r = call f(true, xs[i]) } else { let absent = default; r = call f(false, absent) }
 *
 * An argument whose presence or key is known, and one that is itself a parameter with
 * storage, needs no case.
 */

import { op, rv } from "../mir/construct.ts";
import type { Operand, Place, Rvalue } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { FnId, TyId } from "../support/ids.ts";
import { type Arg, type OptionalTarget, type ParamAbi, type PlaceRef, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import type { Instance } from "./instances.ts";
import { placeholder } from "./optional-params.ts";
import { knownPresence, optionalOf, refOf, valueOf, withTarget } from "./targets.ts";

/** One parameter with what is passed for it. */
export interface Passed {
  readonly abi: ParamAbi;
  /** Null exactly for a parameter that is bound to a function. */
  readonly arg: Arg | null;
}

/** What the caller does with a call; it runs once per case. */
export type EmitCall = (call: Rvalue) => void;

/** An argument after the work that is the same in every case. */
type Ready =
  | { readonly kind: "operand"; readonly operand: Operand }
  | { readonly kind: "place"; readonly at: PlaceRef & { readonly kind: "target" } }
  | { readonly kind: "optional"; readonly at: OptionalTarget; readonly abi: ParamAbi & { readonly kind: "optional" } };

/** The parameters of an instance with the arguments of one call of the source. */
export function passedTo({ leading, params }: Instance, args: readonly (Arg | null)[]): readonly Passed[] {
  if (args.length !== params.length) bug(`a call passes ${args.length} arguments for ${params.length} parameters`);
  return [...leading, ...params.map((abi, i) => ({ abi, arg: args[i] ?? null }))];
}

/** Writes the call, once per case of its arguments. */
export function emitCall(cx: FnCx, fn: FnId, passed: readonly Passed[], emit: EmitCall): void {
  emitCases(cx, fn, readyAll(cx, passed), 0, [], emit);
}

/** Calls a function and gives the result. A function that returns nothing gives the unit constant. */
export function callFn(cx: FnCx, fn: FnId, passed: readonly Passed[]): Operand {
  const { ret } = cx.shared.b.fns.get(fn);
  const ready = readyAll(cx, passed);
  const emit = (to: EmitCall) => emitCases(cx, fn, ready, 0, [], to);
  return receive(cx, ret, ready.some(hasCases), emit);
}

/** The value `emit` produces. `cases`: it can run its callback more than once, on paths that exclude each other. */
function receive(cx: FnCx, ty: TyId, cases: boolean, emit: (to: EmitCall) => void): Operand {
  const { f } = cx;
  if (ty === cx.shared.types.unit) {
    emit((call) => f.eval(call));
    return f.unit();
  }
  if (cases) {
    const result = cx.slot(ty);
    emit((call) => f.assign(result, call));
    return op.read(result);
  }
  let result: Operand | null = null;
  emit((call) => {
    result = cx.temp(ty, call);
  });
  return result ?? bug("a call without a case");
}

function readyAll(cx: FnCx, passed: readonly Passed[]): readonly Ready[] {
  return passed.flatMap(({ abi, arg }): readonly Ready[] => {
    if (abi.kind === "static") return [];
    return [ready(cx, abi, arg ?? bug("a parameter that holds a value is passed none"))];
  });
}

function ready(cx: FnCx, abi: Exclude<ParamAbi, { readonly kind: "static" }>, arg: Arg): Ready {
  switch (abi.kind) {
    case "value":
      return { kind: "operand", operand: valueOf(cx, arg) };
    case "mut": {
      const at = refOf(cx, arg);
      // The value of an optional alias is made for the call: a write to it has nowhere else to go.
      return { kind: "place", at: at.kind === "target" ? at : target(placeOfValue(cx, valueOf(cx, at))) };
    }
    case "optional": {
      if (arg.kind === "operand" && arg.operand.kind === "const" && arg.operand.value.kind === "none") {
        return { kind: "optional", abi, at: { kind: "optional", ty: abi.ty, present: cx.f.bool(false), payload: placeholder(cx, abi.payload), stored: true } };
      }
      return { kind: "optional", abi, at: optionalOf(cx, refOf(cx, arg)) };
    }
    default:
      return unreachable(abi, "parameter convention");
  }
}

function placeOfValue(cx: FnCx, value: Operand): Place {
  return value.kind === "const" ? cx.f.local(cx.f.let(value.ty, rv.use(value))) : value.place;
}

/** Whether the location has to be tested before the call. */
function hasCases(arg: Ready): boolean {
  switch (arg.kind) {
    case "operand":
      return false;
    case "place":
      return arg.at.steps.length > 0;
    case "optional":
      return arg.at.payload.steps.length > 0 || needsTest(arg.at);
    default:
      return unreachable(arg, "argument");
  }
}

function needsTest(at: OptionalTarget): boolean {
  return !at.stored && knownPresence(at) === null;
}

function emitCases(cx: FnCx, fn: FnId, args: readonly Ready[], from: number, done: readonly Operand[], emit: EmitCall): void {
  const arg = args[from];
  if (arg === undefined) return emit(rv.call(fn, done));
  const next = (...operands: readonly Operand[]) => emitCases(cx, fn, args, from + 1, [...done, ...operands], emit);
  switch (arg.kind) {
    case "operand":
      return next(arg.operand);
    case "place":
      return withTarget(cx, arg.at, (place) => next(op.read(place)));
    case "optional": {
      const { at, abi } = arg;
      // The callee can set a "mut" flag, so the flag is a local.
      const flag = (present: Operand) => (abi.flag === "mut" && present.kind === "const" ? cx.temp(present.ty, rv.use(present), "present") : present);
      const given = (present: Operand) => withTarget(cx, at.payload, (place) => next(flag(present), op.read(place)));
      const absent = () => next(flag(cx.f.bool(false)), op.read(placeholder(cx, abi.payload).base));
      if (at.stored) return given(at.present);
      const known = knownPresence(at);
      if (known !== null) return known ? given(at.present) : absent();
      return cx.f.if_(at.present, () => given(cx.f.bool(true)), absent);
    }
    default:
      return unreachable(arg, "argument");
  }
}
