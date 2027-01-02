/**
 * Replaces the downcasts that are left in places. An `unwrap` before the statement binds
 * the payload to a local, in the strongest way the statement uses it, and the places of
 * the statement start at the local.
 */

import { unreachable } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { containsPlace, samePlace } from "../../mir/dataflow-places.ts";
import type { Binding, MatchPattern, MirFn, MirStmt, Place, TrapReason } from "../../mir/nodes.ts";
import { bindsOf, forEachPlace, mapPlaces, type PlaceAccess, rewriteBlock } from "../../mir/visit.ts";
import { type Body, type Downcast, isDowncast, localPlace, newLocal, type OwnershipContext } from "./context.ts";
import { letValue } from "./edit.ts";

export function unwrapPayloads(cx: OwnershipContext, body: Body): void {
  rewriteBlock(body.block, (stmt) => {
    const separated = storeLast(cx, body, stmt);
    return separated.flatMap((each) => unwrapped(cx, body, each));
  });
}

/** A value that takes more than a read of a value local is there before the payload it is stored in is borrowed. */
function storeLast(cx: OwnershipContext, { fn }: Body, stmt: MirStmt): readonly MirStmt[] {
  if (stmt.kind !== "assign" || !stmt.place.proj.some(isDowncast)) return [stmt];
  const { value, place, span } = stmt;
  if (value.kind === "use" && (value.value.kind === "const" || isValueLocal(fn, value.value.place))) return [stmt];
  const held = letValue(fn, "value", place.ty, value, span);
  const stored = localPlace(fn, held.local);
  stmt.value = rv.use(cx.copyable(place.ty) ? op.copy(stored) : op.move(stored));
  return [held, stmt];
}

function isValueLocal({ locals }: MirFn, { base, proj }: Place): boolean {
  return base.kind === "local" && proj.length === 0 && locals.get(base.local).binding === "value";
}

/** A payload, or for a sum one field of it. */
interface Part {
  readonly place: Place;
  /** The last step of the place. */
  readonly step: Downcast;
  binding: Binding;
}

function unwrapped(cx: OwnershipContext, { fn }: Body, stmt: MirStmt): readonly MirStmt[] {
  const before: MirStmt[] = [];
  for (;;) {
    const parts = partsOf(cx, { fn }, stmt);
    const [first] = parts;
    if (first === undefined) return [...before, stmt];
    // The fields of one variant come out of it together.
    const whole = enclosing(cx, { fn }, first.place);
    const together = parts.filter((other) => sameCase(first, other));
    const named = together.map(({ place, step, binding }) => {
      const field = step.kind === "variantField" ? step.field : null;
      return { field, place, local: newLocal(fn, { name: field ?? "payload", ty: place.ty, span: stmt.span, binding }) };
    });
    const { step } = first;
    before.push({ kind: "unwrap", place: whole, pattern: patternOf(step), binds: named.map(({ field, local }) => ({ field, local })), trap: trapOf(step), span: stmt.span });
    mapPlaces(stmt, fn, (place) => {
      const part = named.find((each) => containsPlace(each.place, place));
      return part === undefined ? place : below(part.local, place, part.place.proj.length);
    });
  }
}

function below(local: MirLocalId, { proj, ty }: Place, from: number): Place {
  return { base: { kind: "local", local }, proj: proj.slice(from), ty };
}

/** The payloads the places of the statement are in, each up to its first downcast. */
function partsOf(cx: OwnershipContext, { fn }: Pick<Body, "fn">, stmt: MirStmt): readonly Part[] {
  const parts: Part[] = [];
  forEachPlace(stmt, fn, (place, access) => {
    const step = place.proj.find(isDowncast);
    if (step === undefined) return;
    const at = place.proj.indexOf(step);
    const part = cx.retype(fn, { ...place, proj: place.proj.slice(0, at + 1) });
    const binding = bindingFor(cx, { fn }, stmt, access);
    const known = parts.find((other) => samePlace(other.place, part));
    if (known === undefined) parts.push({ place: part, step, binding });
    else if (STRENGTH[binding] > STRENGTH[known.binding]) known.binding = binding;
  });
  return parts;
}

/** An owned payload can be written, and a payload lent for writing can be read. */
const STRENGTH: Readonly<Record<Binding, number>> = { ref: 0, mut: 1, value: 2 };

function bindingFor(cx: OwnershipContext, { fn }: Pick<Body, "fn">, stmt: MirStmt, access: PlaceAccess): Binding {
  switch (access) {
    case "read":
    case "borrow":
    case "name":
      return "ref";
    case "move":
      return "value";
    case "write":
    case "readWrite":
      return "mut";
    // What one arm binds can move while another arm writes: a payload that is owned serves both.
    case "borrowMut":
      return movesPart(cx, { fn }, stmt) ? "value" : "mut";
    case "bind":
      return movesPart(cx, { fn }, stmt) ? "value" : "ref";
    default:
      return unreachable(access, "place access");
  }
}

/** A bind of the statement takes a part that is no bitwise copy. */
function movesPart(cx: OwnershipContext, { fn }: Pick<Body, "fn">, stmt: MirStmt): boolean {
  const binds = stmt.kind === "match" || stmt.kind === "unwrap" ? bindsOf(stmt) : [];
  return binds.some(({ local }) => fn.locals.get(local).binding === "value" && !cx.copyable(fn.locals.get(local).ty));
}

function enclosing(cx: OwnershipContext, { fn }: Pick<Body, "fn">, part: Place): Place {
  return cx.retype(fn, { ...part, proj: part.proj.slice(0, -1) });
}

/** The parts come out of one value with one pattern. */
function sameCase({ place: a, step: x }: Part, { place: b, step: y }: Part): boolean {
  if (a.proj.length !== b.proj.length || !samePlace({ ...a, proj: a.proj.slice(0, -1) }, { ...b, proj: b.proj.slice(0, -1) })) return false;
  return x.kind === "variantField" ? y.kind === "variantField" && x.variant === y.variant : samePlace(a, b);
}

function patternOf(step: Downcast): MatchPattern {
  switch (step.kind) {
    case "variant":
      return { kind: "variant", name: step.name };
    case "variantField":
      return { kind: "variant", name: step.variant };
    case "some":
      return { kind: "some" };
    default:
      return unreachable(step, "downcast");
  }
}

function trapOf(step: Downcast): TrapReason {
  return step.kind === "some" ? "assert-present" : "assert-variant";
}
