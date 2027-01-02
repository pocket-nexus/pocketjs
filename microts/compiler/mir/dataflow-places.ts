// Equality and containment of places, and places with an element at an unknown position.
// `placesOverlap` in place.ts says when two places may share storage; the functions here
// say when one certainly contains the other.

import { unreachable } from "../support/assert.ts";
import { idOf, type MirLocalId, type TyId } from "../support/ids.ts";
import type { Operand, Place, PlaceBase, Projection } from "./nodes.ts";
import { constsEqual } from "./place.ts";
import { forEachOperandInPlace } from "./walk.ts";

/** Stands for the variable of an index nobody knows. No function has a local with this id. */
const UNKNOWN = idOf<MirLocalId>(-1);

function unknownIndex(operand: Operand): Operand {
  const ty = operand.kind === "const" ? operand.ty : operand.place.ty;
  return { kind: "read", place: { base: { kind: "local", local: UNKNOWN }, proj: [], ty } };
}

/**
 * The element a loop is at. The local of the element stands for its position: while the
 * local is in scope the element is one and the same, and a new turn gives it another.
 */
export function elementOf(local: MirLocalId, usize: TyId): Projection {
  return { kind: "index", index: { kind: "read", place: { base: { kind: "local", local }, proj: [], ty: usize } } };
}

/** The local whose value the operand of an index or unit projection is; null for a constant. */
export function localOf(operand: Operand): MirLocalId | null {
  return operand.kind !== "const" && operand.place.base.kind === "local" ? operand.place.base.local : null;
}

/** The locals that select an element or an instance in the place. */
export function indexLocals(place: Place): readonly MirLocalId[] {
  const found: MirLocalId[] = [];
  forEachOperandInPlace(place, (operand) => {
    const local = localOf(operand);
    if (local !== null && local !== UNKNOWN) found.push(local);
  });
  return found;
}

/**
 * The place with an unknown position wherever `forget` holds for the selecting operand.
 * It overlaps whatever the place overlaps for some value of those operands.
 */
export function forgetIndices(place: Place, forget: (operand: Operand) => boolean): Place {
  const step = (at: Projection): Projection => {
    if (at.kind === "index") return forget(at.index) ? { kind: "index", index: unknownIndex(at.index) } : at;
    if (at.kind === "unit") return forget(at.instance) ? { kind: "unit", instance: unknownIndex(at.instance) } : at;
    return at;
  };
  const { base } = place;
  return { ...place, base: base.kind === "cell" && forget(base.instance) ? { ...base, instance: unknownIndex(base.instance) } : base, proj: place.proj.map(step) };
}

export function forgetLocal(place: Place, local: MirLocalId): Place {
  return forgetIndices(place, (operand) => localOf(operand) === local);
}

/** The two places are written the same way: at one point of the program they are the same storage. */
export function samePlace(a: Place, b: Place): boolean {
  return a.proj.length === b.proj.length && containsPlace(a, b);
}

/** At one point of the program `inner` is `outer` or a part of it. */
export function containsPlace(outer: Place, inner: Place): boolean {
  return startsWith(outer, inner, sameValue);
}

/** The places have the same steps from the same base, and `same` holds for each pair of operands that select something in them. */
export function samePlaceBy(a: Place, b: Place, same: SameAtom): boolean {
  return a.proj.length === b.proj.length && startsWith(a, b, same);
}

/** The places have one text. Two elements at unknown positions are written alike and may be different elements. */
export function writtenAlike(a: Place, b: Place): boolean {
  return samePlaceBy(a, b, sameAtom);
}

type SameAtom = (a: Operand, b: Operand) => boolean;

function startsWith(outer: Place, inner: Place, same: SameAtom): boolean {
  return sameBase(outer.base, inner.base, same) && outer.proj.length <= inner.proj.length && outer.proj.every((step, i) => sameStep(step, inner.proj[i], same));
}

function sameBase(a: PlaceBase, b: PlaceBase, same: SameAtom): boolean {
  switch (a.kind) {
    case "local":
      return b.kind === "local" && a.local === b.local;
    case "cap":
      return b.kind === "cap" && a.cap === b.cap;
    case "static":
      return b.kind === "static" && a.static === b.static;
    case "cell":
      return b.kind === "cell" && a.cell === b.cell && same(a.instance, b.instance);
    default:
      return unreachable(a, "place base");
  }
}

/** The steps are written the same way. */
export function stepsAlike(a: Projection, b: Projection): boolean {
  return sameStep(a, b, sameAtom);
}

function sameStep(a: Projection, b: Projection | undefined, same: SameAtom): boolean {
  if (b === undefined) return false;
  switch (a.kind) {
    case "field":
      return b.kind === "field" && a.name === b.name;
    case "tupleField":
      return b.kind === "tupleField" && a.index === b.index;
    case "index":
      return b.kind === "index" && same(a.index, b.index);
    case "variant":
      return b.kind === "variant" && a.name === b.name;
    case "variantField":
      return b.kind === "variantField" && a.variant === b.variant && a.field === b.field;
    case "some":
    case "inner":
      return a.kind === b.kind;
    case "unit":
      return b.kind === "unit" && same(a.instance, b.instance);
    case "cell":
      return b.kind === "cell" && a.cell === b.cell;
    default:
      return unreachable(a, "projection");
  }
}

/** A constant, or the whole value of a local. */
function sameAtom(a: Operand, b: Operand): boolean {
  if (a.kind === "const" || b.kind === "const") return a.kind === "const" && b.kind === "const" && constsEqual(a.value, b.value);
  const local = localOf(a);
  return local !== null && local === localOf(b);
}

function sameValue(a: Operand, b: Operand): boolean {
  return sameAtom(a, b) && localOf(a) !== UNKNOWN;
}
