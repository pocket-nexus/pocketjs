/**
 * A place that is read and then stored to gives its value away at the moment it gets the new
 * one: `let v = P; …; P = V` is `…; let n = V; let v = replace P, n`. This is for types
 * without a default value, which `take` cannot move out of a place.
 *
 * Until the store the place still has the value, so the statements between the two, and `V`,
 * name the place where they named `v`. They read it, and nothing among them writes it.
 */

import { op, rv } from "../../mir/construct.ts";
import { indexLocals, samePlace } from "../../mir/dataflow-places.ts";
import type { MirBlock, MirStmt, Place } from "../../mir/nodes.ts";
import { placesOverlap } from "../../mir/place.ts";
import { PlaceTree } from "../../mir/place-tree.ts";
import { forEachDeclaredLocal, forEachNestedBlock, forEachPlace, forEachStmt, lateBindingOf } from "../../mir/visit.ts";
import { accessesOf, calleeOf } from "./access.ts";
import { Aliases, type Storage } from "./alias.ts";
import { type Body, localPlace, mayTrap, type OwnershipContext, rootLocal } from "./context.ts";
import { type Let, letRef, letValue, substitute } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { usesOf } from "./uses.ts";

export function exchangeValues(cx: OwnershipContext, body: Body, effects: CallEffects): void {
  exchangeIn(cx, body, body.block, new Aliases(cx, body), effects);
}

type Assign = Extract<MirStmt, { readonly kind: "assign" }>;

function exchangeIn(cx: OwnershipContext, body: Body, block: MirBlock, aliases: Aliases, effects: CallEffects): void {
  const { fn } = body;
  const stored = new PlaceTree<MirStmt>();
  for (const stmt of block.stmts) if (stmt.kind === "assign" && lateBindingOf(stmt) === null) stored.add(stmt.place, stmt);
  for (const stmt of [...block.stmts]) {
    forEachNestedBlock(stmt, (nested) => exchangeIn(cx, body, nested, aliases, effects));
    if (stmt.kind !== "let" || stmt.value?.kind !== "use" || stmt.value.value.kind === "const") continue;
    const { place } = stmt.value.value;
    if (cx.copyable(place.ty) || cx.defaultable(place.ty) || stored.at(place).length === 0) continue;
    const from = block.stmts.indexOf(stmt);
    const store = storeAfter(cx, body, block, from, stmt, place, aliases, effects);
    if (store === null) continue;
    const at = block.stmts.indexOf(store);
    const next = letValue(fn, "next", place.ty, store.value, store.span);
    const between = [...block.stmts.slice(from + 1, at), next];
    substitute(fn, { stmts: between }, stmt.local, place);
    stmt.value = rv.replace(place, op.read(localPlace(fn, next.local)));
    // A place that does not exist stops the program before the statements that follow the read.
    const checked = mayTrap(place) ? [letRef(fn, "old", place, false, stmt.span)] : [];
    for (const each of checked) aliases.declare(each);
    block.stmts.splice(from, at - from + 1, ...checked, ...between, stmt);
  }
}

/** The assignment that gives the place its next value, when the read can wait for it. */
function storeAfter(cx: OwnershipContext, body: Body, block: MirBlock, from: number, read: Let, place: Place, aliases: Aliases, effects: CallEffects): Assign | null {
  const source = aliases.resolve(place);
  for (const stmt of block.stmts.slice(from + 1)) {
    const isStore = stmt.kind === "assign" && lateBindingOf(stmt) === null && samePlace(stmt.place, place);
    let waits = true;
    forEachStmt({ stmts: [stmt] }, (inner) => {
      cx.work.count(1);
      waits &&= leavesAlone(cx, body, aliases, inner, { read, place, source, store: isStore ? stmt : null }, effects);
    });
    if (!waits) return null;
    if (isStore) return isUsedAfter(body, block, stmt, read) ? stmt : null;
  }
  return null;
}

interface Exchange {
  readonly read: Let;
  readonly place: Place;
  readonly source: Storage;
  /** The statement itself when it is the store. */
  readonly store: Assign | null;
}

/** The statement does not write the place or what selects it, and only looks at the value that was read. */
function leavesAlone(cx: OwnershipContext, body: Body, aliases: Aliases, stmt: MirStmt, { read, place, source, store }: Exchange, effects: CallEffects): boolean {
  const { fn } = body;
  const selectors = indexLocals(place);
  const callee = calleeOf(stmt);
  if (callee !== null && effects.writesState(callee, source.place)) return false;
  let keeps = true;
  forEachDeclaredLocal(stmt, (local) => void (keeps &&= !selectors.includes(local)));
  for (const { storage, effect, exclusive, creates } of accessesOf(cx, body, aliases, stmt)) {
    const root = rootLocal(storage.place);
    const isOld = root === read.local;
    const met = aliases.meet(storage, source);
    const isStored = stmt === store && effect === "write";
    if (exclusive && !isStored && met !== null && placesOverlap(...met)) keeps = false;
    if (exclusive && root !== null && (isOld || selectors.includes(root))) keeps = false;
    // A reference to the old value would name the place.
    if (isOld && creates.length > 0) keeps = false;
  }
  for (const { operand, role } of usesOf(cx, fn, stmt)) if (role === "consume" && operand.kind !== "const" && rootLocal(aliases.resolve(operand.place).place) === read.local) keeps = false;
  return keeps;
}

function isUsedAfter(body: Body, block: MirBlock, store: MirStmt, read: Let): boolean {
  return block.stmts.slice(block.stmts.indexOf(store) + 1).some((after) => {
    let used = false;
    forEachStmt({ stmts: [after] }, (stmt) => forEachPlace(stmt, body.fn, (place) => void (used ||= rootLocal(place) === read.local)));
    return used;
  });
}
