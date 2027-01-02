/**
 * The notes of a program that is lowered for the identity check: `NotedObject` in
 * mir/nodes.ts says what they are. Every function here leaves its argument as it is in a
 * program that is lowered without notes.
 *
 * A name of the source that is a local of MIR, and a value in a temporary, needs no note:
 * the interpreter knows what they hold. The others are
 * - a name that is a place without a local: one that can be absent, one with a selection at
 *   run time, a parameter of an inline lambda, the variable of an optional chain, and a
 *   constant of a module that names a place;
 * - the element at the position that a function or a search gives;
 * - an object that is evaluated before other code of the same expression: a receiver, an
 *   argument, the object around the target of an assignment, the array around an index;
 * - the array of a loop that counts.
 */

import type { HirExpr } from "../hir/nodes.ts";
import type { Makes, Operand, Place, Projection, Rvalue } from "../mir/nodes.ts";
import { type DefId, type FnId, idOf, type NoteId, type TyId } from "../support/ids.ts";
import { unreachable } from "../support/assert.ts";
import { type PlaceRef, type Target, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { hasEffect } from "./expr.ts";
import { knownPresence, withTarget } from "./targets.ts";

/** The notes of one program. */
export class Notes {
  private count = 0;
  private readonly constants = new Map<DefId, NoteId>();
  private readonly results = new Map<FnId, NoteId>();

  next(): NoteId {
    return idOf<NoteId>(this.count++);
  }

  /** The note of a module-level constant that names a place. */
  constant(def: DefId): NoteId {
    return this.sharedBy(this.constants, def);
  }

  /** The note of the object whose place a function returns. The caller reads it at once. */
  result(fn: FnId): NoteId {
    return this.sharedBy(this.results, fn);
  }

  private sharedBy<K>(known: Map<K, NoteId>, key: K): NoteId {
    const id = known.get(key) ?? this.next();
    known.set(key, id);
    return id;
  }
}

// ------------------------------------------------------------------------------------
// Objects in hand
// ------------------------------------------------------------------------------------

/** The location as the object that is there now. */
export function hold<T extends PlaceRef>(cx: FnCx, ref: T): T;
export function hold(cx: FnCx, ref: PlaceRef): PlaceRef {
  const at = ref.kind === "optional" ? ref.payload : ref;
  const isHeld = at.steps.length === 0 && cx.holdsObject(at.base);
  return isHeld ? ref : noted(cx, ref);
}

/** The location with a note of its own. */
function noted(cx: FnCx, ref: PlaceRef): PlaceRef {
  const { notes, tys } = cx.shared;
  const at = ref.kind === "optional" ? ref.payload : ref;
  if (notes === null || !tys.isAggregate(at.ty)) return ref;
  const id = notes.next();
  whenPresent(cx, ref, () => note(cx, id, at, false));
  const held = marked(at, id);
  return ref.kind === "optional" ? { ...ref, payload: held } : held;
}

/** As `hold`, where `later` is evaluated between now and the use. */
export function holdAcross<T extends PlaceRef>(cx: FnCx, ref: T, later: readonly HirExpr[]): T {
  return isCrossed(cx, later) ? hold(cx, ref) : ref;
}

/** As `holdAcross`, for the value of an operand. */
export function holdOperand(cx: FnCx, value: Operand, later: readonly HirExpr[]): Operand {
  if (value.kind !== "read") return value;
  const { base } = holdAcross(cx, target(value.place), later);
  return base === value.place ? value : { kind: "read", place: base };
}

/** The target of an assignment as a part of the object that is around it now. */
export function holdOwner<T extends PlaceRef>(cx: FnCx, ref: T, later: readonly HirExpr[]): T;
export function holdOwner(cx: FnCx, ref: PlaceRef, later: readonly HirExpr[]): PlaceRef {
  if (!isCrossed(cx, later)) return ref;
  if (ref.kind === "target") return ownerHeld(cx, ref);
  return { ...ref, payload: ownerHeld(cx, ref.payload) };
}

function ownerHeld(cx: FnCx, at: Target): Target {
  const inSteps = at.steps.findLastIndex((step) => step.kind === "key" || step.kind === "member" || (step.kind === "proj" && isInside(step.proj)));
  if (inSteps >= 0) {
    // The type of the location around the part is of no use here.
    const { base, steps } = hold(cx, { ...at, steps: at.steps.slice(0, inSteps) });
    return { ...at, base, steps: [...steps, ...at.steps.slice(inSteps)] };
  }
  const { base } = at;
  const length = base.proj.findLastIndex(isInside);
  if (length < 0) return at;
  const { of } = hold(cx, target(cx.f.within(base, length))).base;
  return of === undefined ? at : { ...at, base: { ...base, of } };
}

/** A step into an object of JavaScript. */
function isInside(step: Projection): boolean {
  switch (step.kind) {
    case "field":
    case "tupleField":
    case "index":
    case "variantField":
    case "cell":
      return true;
    case "variant":
    case "some":
    case "inner":
    case "unit":
      return false;
    default:
      return unreachable(step, "projection");
  }
}

function isCrossed(cx: FnCx, later: readonly HirExpr[]): boolean {
  return cx.shared.notes !== null && later.some((expr) => hasEffect(cx, expr));
}

function note(cx: FnCx, id: NoteId, at: Target, shared: boolean): void {
  withTarget(cx, at, (place) => cx.f.push({ kind: "note", id, shared, place, span: cx.f.span }));
}

/** Writes code for the payload of a location, which is there only when the location is present. */
function whenPresent(cx: FnCx, ref: PlaceRef, write: () => void): void {
  const known = ref.kind === "target" ? true : knownPresence(ref);
  if (known === true) write();
  else if (known === null && ref.kind === "optional") cx.f.if_(ref.present, write);
}

function marked(at: Target, id: NoteId): Target {
  if (at.steps.length > 0) return { ...at, steps: [...at.steps, { kind: "noted", note: id }] };
  return { ...at, base: { ...at.base, of: { note: id, depth: at.base.proj.length } } };
}

// ------------------------------------------------------------------------------------
// Notes that more than one function uses
// ------------------------------------------------------------------------------------

/** Says what a constant of a module names, at its declaration. */
export function noteConstant(cx: FnCx, def: DefId, ref: () => PlaceRef): void {
  const { notes } = cx.shared;
  if (notes !== null) noteShared(cx, notes.constant(def), ref());
}

/** The location that a constant of a module names, at a use of it. */
export function asConstant(cx: FnCx, def: DefId, ref: PlaceRef): PlaceRef {
  const { notes } = cx.shared;
  return notes === null ? ref : asShared(cx, notes.constant(def), ref);
}

/** Says whose place the function returns. */
export function noteResult(cx: FnCx, place: Target): void {
  const { notes } = cx.shared;
  if (notes !== null) noteShared(cx, notes.result(cx.f.fn.id), place);
}

/** The location a call gives, as the object that the function had. */
export function asResult(cx: FnCx, fn: FnId, ref: PlaceRef): PlaceRef {
  const { notes } = cx.shared;
  return notes === null ? ref : noted(cx, asShared(cx, notes.result(fn), ref));
}

function noteShared(cx: FnCx, id: NoteId, ref: PlaceRef): void {
  const at = ref.kind === "optional" ? ref.payload : ref;
  if (cx.shared.tys.isAggregate(at.ty)) whenPresent(cx, ref, () => note(cx, id, at, true));
}

function asShared(cx: FnCx, id: NoteId, ref: PlaceRef): PlaceRef {
  const at = ref.kind === "optional" ? ref.payload : ref;
  if (!cx.shared.tys.isAggregate(at.ty)) return ref;
  return ref.kind === "optional" ? { ...ref, payload: marked(at, id) } : marked(at, id);
}

/** A note that other code gives its object, for a location that is named afterwards; null without notes. */
export function laterNote(cx: FnCx): { readonly set: (place: Place) => void; readonly as: (ref: PlaceRef) => PlaceRef } | null {
  const { notes } = cx.shared;
  if (notes === null) return null;
  const id = notes.next();
  return {
    set: (place) => {
      if (cx.shared.tys.isAggregate(place.ty)) note(cx, id, target(place), false);
    },
    as: (ref) => asShared(cx, id, ref),
  };
}

// ------------------------------------------------------------------------------------
// What a value makes
// ------------------------------------------------------------------------------------

/** The rvalue with what JavaScript makes there. */
export function making(cx: FnCx, value: Rvalue, makes: Extract<Makes, { readonly kind: "array" | "deep" }>["kind"]): Rvalue {
  const isNoted = cx.shared.notes !== null && (value.kind === "use" || value.kind === "rt");
  return isNoted ? { ...value, makes: { kind: makes } } : value;
}

/** The value `convert` makes of another one, which is the same object in JavaScript. */
export function asSameObject(cx: FnCx, value: Operand, to: TyId, convert: () => Operand): Operand {
  const { notes, tys } = cx.shared;
  if (notes === null || value.kind === "const" || !tys.isAggregate(value.place.ty) || !tys.isAggregate(to)) return convert();
  const id = notes.next();
  note(cx, id, target(value.place), false);
  const made = convert();
  if (made.kind === "const") return made;
  return cx.temp(to, { kind: "use", value: made, makes: { kind: "same", note: id } });
}

/** An array at a place whose elements are replaced by those of another array; null without notes. */
export function sameArray(cx: FnCx, place: Place): ((value: Operand) => Rvalue) | null {
  const { notes } = cx.shared;
  if (notes === null) return null;
  const id = notes.next();
  note(cx, id, target(place), false);
  return (value) => ({ kind: "use", value, makes: { kind: "content", note: id } });
}

