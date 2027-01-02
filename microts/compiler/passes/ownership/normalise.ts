/**
 * Brings a body into the form the other parts of the pass work on. The program means the
 * same afterwards:
 *
 * - an operand inside a place is a constant or a "value" local, and the places of
 *   references, loops and sorts name their elements by locals nobody assigns again;
 * - a value that is read and then replaced leaves its place by `replace`: see exchange.ts;
 * - the item of a loop is a reference, unless it is a bitwise copy;
 * - an arm of a `match` binds the payload its body uses;
 * - a local that holds the value of a place, is not changed and ends before the place
 *   changes is a reference to the place. own.ts turns the ones back that should own it.
 */

import { unreachable } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { containsPlace, indexLocals, samePlace } from "../../mir/dataflow-places.ts";
import type { MatchArm, MatchPattern, MirStmt, Place, Projection } from "../../mir/nodes.ts";
import { project } from "../../mir/place.ts";
import { forEachPlace, forEachStmt } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { type Body, type OwnershipContext, localPlace, newLocal, rootLocal, setBinding } from "./context.ts";
import { Edits, insertBefore, letRef, letValue, type Let, pinned, rebase, replaceIndex, statements } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { exchangeValues } from "./exchange.ts";
import { Flow } from "./flow.ts";
import { usesOf } from "./uses.ts";

export function normalise(cx: OwnershipContext, body: Body, effects: CallEffects): void {
  valueAtoms(cx, body);
  exchangeValues(cx, body, effects);
  lendItems(cx, body);
  const changes = assignedLocals(cx, body);
  pinIndices(cx, body, (local) => changes.has(local));
  bindPayloads(cx, body, (local) => changes.has(local));
  lendSnapshots(cx, body, effects);
}

/** An operand inside a place that is a reference local becomes a local with its value. A value that is read and dropped is not copied. */
function valueAtoms(cx: OwnershipContext, { fn, block }: Body): void {
  insertBefore(block, (stmt) => {
    const references = new Set<MirLocalId>();
    forEachPlace(stmt, fn, (place) => {
      for (const local of indexLocals(place)) if (fn.locals.get(local).binding !== "value") references.add(local);
    });
    return [...references].map((local) => {
      const from = localPlace(fn, local);
      const held = letValue(fn, fn.locals.get(local).name, from.ty, rv.use(op.read(from)), stmt.span);
      replaceIndex(fn, stmt, local, op.read(localPlace(fn, held.local)));
      return held;
    });
  });
  const unused = new Edits();
  for (const stmt of statements(block)) {
    if (stmt.kind !== "eval" || stmt.value.kind !== "use" || stmt.value.value.kind === "const") continue;
    const { place } = stmt.value.value;
    if (!cx.copyable(place.ty)) unused.replace(stmt, [letRef(fn, "unused", place, false, stmt.span)]);
  }
  unused.apply(block);
}

/** A loop lends its elements. A body that changes its own copy of one makes the copy itself. */
function lendItems(cx: OwnershipContext, body: Body): void {
  const { fn, block } = body;
  const mutated = mutatedLocals(cx, body);
  for (const stmt of statements(block)) {
    if (stmt.kind !== "forEach") continue;
    const { binding, ty, name } = fn.locals.get(stmt.item);
    if (binding !== "value" || cx.copyable(ty)) continue;
    setBinding(fn, stmt.item, "ref");
    fn.locals.get(stmt.item).mutable = false;
    if (!mutated.has(stmt.item)) continue;
    const own = letValue(fn, name, ty, rv.use(op.read(localPlace(fn, stmt.item))), stmt.span);
    rebase(fn, stmt.body, localPlace(fn, stmt.item), own.local);
    stmt.body.stmts.unshift(own);
  }
}

function pinIndices(cx: OwnershipContext, { fn, block }: Body, changes: (local: MirLocalId) => boolean): void {
  insertBefore(block, (stmt): readonly MirStmt[] => {
    const held = (place: Place, store: (place: Place) => void) => {
      const { before, place: fixed } = pinned(fn, place, changes, stmt.span);
      if (before.length > 0) store(fixed);
      return before;
    };
    if (stmt.kind === "let" && stmt.value?.kind === "ref") {
      const { value } = stmt;
      return held(value.place, (place) => void (stmt.value = { ...value, place }));
    }
    const snapshot = snapshotOf(cx, stmt);
    if (snapshot !== null) return held(snapshot.place, (place) => void (snapshot.stmt.value = rv.use(op.read(place))));
    if (stmt.kind === "forEach" && stmt.source.kind !== "const") return held(stmt.source.place, (place) => void (stmt.source = op.read(place)));
    if (stmt.kind === "sortBy") return held(stmt.target, (place) => void (stmt.target = place));
    return [];
  });
}

/** The binds are references; the ones the body writes through are exclusive. */
function bindPayloads(cx: OwnershipContext, body: Body, changes: (local: MirLocalId) => boolean): void {
  const { fn, block } = body;
  const binds = new Set<MirLocalId>();
  for (const stmt of statements(block)) {
    if (stmt.kind !== "match" || indexLocals(stmt.scrutinee).some(changes)) continue;
    for (const arm of stmt.arms) for (const local of bindArm(cx, body, stmt, arm)) binds.add(local);
  }
  if (binds.size === 0) return;
  const aliases = new Aliases(cx, body);
  forEachStmt(block, (stmt) => {
    for (const { storage, exclusive } of accessesOf(cx, body, aliases, stmt)) {
      if (exclusive) for (const local of storage.via) if (binds.has(local)) setBinding(fn, local, "mut");
    }
  });
}

function bindArm(cx: OwnershipContext, { fn }: Body, { scrutinee, span }: Extract<MirStmt, { readonly kind: "match" }>, arm: MatchArm): readonly MirLocalId[] {
  const parts: Place[] = [];
  forEachStmt(arm.body, (stmt) =>
    forEachPlace(stmt, fn, (place) => {
      const step = place.proj[scrutinee.proj.length];
      // A downcast to another case is a trap, which the unwrap that replaces it keeps.
      if (step === undefined || !isPayloadOf(arm.pattern, step) || !containsPlace(scrutinee, place)) return;
      const part = project(cx.env(fn), scrutinee, step);
      if (!parts.some((known) => samePlace(known, part))) parts.push(part);
    }),
  );
  return parts.map((part) => {
    const step = part.proj.at(-1);
    const field = step?.kind === "variantField" ? step.field : null;
    const local = newLocal(fn, { name: field ?? "payload", ty: part.ty, span, binding: "ref" });
    rebase(fn, arm.body, part, local);
    arm.binds.push({ field, local });
    return local;
  });
}

/** The projection reaches what the pattern has established. */
function isPayloadOf(pattern: MatchPattern, step: Projection): boolean {
  switch (step.kind) {
    case "some":
      return pattern.kind === "some";
    case "variant":
      return pattern.kind === "variant" && pattern.name === step.name;
    case "variantField":
      return pattern.kind === "variant" && pattern.name === step.variant;
    case "field":
    case "tupleField":
    case "index":
    case "inner":
    case "unit":
    case "cell":
      return false;
    default:
      return unreachable(step, "projection");
  }
}

/** `let v = P` for a value that is no bitwise copy. */
function snapshotOf(cx: OwnershipContext, stmt: MirStmt): { readonly stmt: Let; readonly place: Place } | null {
  if (stmt.kind !== "let" || stmt.value?.kind !== "use" || stmt.value.value.kind === "const") return null;
  const { place } = stmt.value.value;
  return cx.copyable(place.ty) ? null : { stmt, place };
}

function lendSnapshots(cx: OwnershipContext, body: Body, effects: CallEffects): void {
  const { fn, block } = body;
  const mutated = mutatedLocals(cx, body);
  const lent: { readonly stmt: Let; readonly place: Place }[] = [];
  forEachStmt(block, (stmt) => {
    const snapshot = snapshotOf(cx, stmt);
    if (snapshot === null || mutated.has(snapshot.stmt.local)) return;
    snapshot.stmt.value = rv.ref(snapshot.place);
    setBinding(fn, snapshot.stmt.local, "ref");
    lent.push(snapshot);
  });
  // A local that owns its value again changes nothing by itself, so it makes no other one unstable twice.
  for (let pending = lent; pending.length > 0; ) {
    const flow = new Flow(cx, body, effects);
    const unstable = new Set(pending.filter(({ stmt }) => !flow.isStable(stmt.local)));
    for (const { stmt, place } of unstable) {
      stmt.value = rv.use(op.read(place));
      setBinding(fn, stmt.local, "value");
    }
    if (unstable.size === 0) return;
    pending = pending.filter((snapshot) => !unstable.has(snapshot));
  }
}

/** The locals whose value is written after the declaration, or through another name. */
export function mutatedLocals(cx: OwnershipContext, body: Body): ReadonlySet<MirLocalId> {
  const aliases = new Aliases(cx, body);
  const mutated = new Set<MirLocalId>();
  forEachStmt(body.block, (stmt) => {
    for (const { storage, exclusive } of accessesOf(cx, body, aliases, stmt)) {
      const root = exclusive ? rootLocal(storage.place) : null;
      if (root !== null) mutated.add(root);
    }
  });
  return mutated;
}

/** The locals that get a new value as a whole. */
function assignedLocals(cx: OwnershipContext, { fn, block }: Body): ReadonlySet<MirLocalId> {
  const assigned = new Set<MirLocalId>();
  const note = ({ base, proj }: Place) => void (base.kind === "local" && proj.length === 0 && assigned.add(base.local));
  forEachStmt(block, (stmt) => {
    forEachPlace(stmt, fn, (place, access) => {
      if (access === "write" || access === "readWrite" || access === "borrowMut") note(place);
    });
    for (const { operand, role } of usesOf(cx, fn, stmt)) if (role === "mut" && operand.kind !== "const") note(operand.place);
  });
  return assigned;
}
