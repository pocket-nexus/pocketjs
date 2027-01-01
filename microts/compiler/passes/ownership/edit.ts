// Edits of a body the parts of the ownership pass have in common.

import { assert } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { type Span } from "../../support/span.ts";
import { op, rv } from "../../mir/construct.ts";
import { containsPlace, indexLocals } from "../../mir/dataflow-places.ts";
import type { MirBlock, MirFn, MirStmt, Operand, Place, Projection, Rvalue } from "../../mir/nodes.ts";
import { forEachNestedBlock, forEachStmt, mapPlaces, rewriteBlock } from "../../mir/visit.ts";
import { localPlace, newLocal } from "./context.ts";

export type Let = Extract<MirStmt, { readonly kind: "let" }>;

/** `let name = value` for a new value local. */
export function letValue(fn: MirFn, name: string, ty: Place["ty"], value: Rvalue, span: Span): Let & { readonly value: Rvalue } {
  return { kind: "let", local: newLocal(fn, { name, ty, span }), value, span };
}

/** A new reference local for the place. */
export function letRef(fn: MirFn, name: string, place: Place, mutable: boolean, span: Span): Let {
  const local = newLocal(fn, { name, ty: place.ty, span, binding: mutable ? "mut" : "ref" });
  return { kind: "let", local, value: rv.ref(place, mutable), span };
}

/** The statements `find` returns are put before the one it was given, null changes nothing. Nested blocks come first. */
export function insertBefore(block: MirBlock, find: (stmt: MirStmt) => readonly MirStmt[]): void {
  rewriteBlock(block, (stmt) => {
    const before = find(stmt);
    return before.length === 0 ? stmt : [...before, stmt];
  });
}

/** Puts the place in front of the projections of every place that starts at the local. */
export function substitute(fn: MirFn, block: MirBlock, local: MirLocalId, by: Place): void {
  forEachStmt(block, (stmt) => {
    mapPlaces(stmt, fn, (place) => (place.base.kind === "local" && place.base.local === local ? { base: by.base, proj: [...by.proj, ...place.proj], ty: place.ty } : place));
  });
}

/** Gives every place at or below `part` the local as its new start, in the block and the blocks inside it. */
export function rebase(fn: MirFn, block: MirBlock, part: Place, local: MirLocalId): void {
  forEachStmt(block, (stmt) => {
    mapPlaces(stmt, fn, (place) => (containsPlace(part, place) ? { base: { kind: "local", local }, proj: place.proj.slice(part.proj.length), ty: place.ty } : place));
  });
}

/** Replaces a local that selects elements or instances. Other uses of the local stay. */
export function replaceIndex(fn: MirFn, stmt: MirStmt, from: MirLocalId, by: Operand): void {
  mapPlaces(stmt, fn, (place) => withIndex(place, from, by));
}

/** The place with the operand in place of the local wherever it selects something. */
export function withIndex(place: Place, from: MirLocalId, by: Operand): Place {
  const swap = (operand: Operand) => (operand.kind !== "const" && isLocal(operand.place, from) ? by : operand);
  const step = (at: Projection): Projection => (at.kind === "index" ? { kind: "index", index: swap(at.index) } : at.kind === "unit" ? { kind: "unit", instance: swap(at.instance) } : at);
  const { base } = place;
  return { ...place, base: base.kind === "cell" ? { ...base, instance: swap(base.instance) } : base, proj: place.proj.map(step) };
}

function isLocal({ base, proj }: Place, local: MirLocalId): boolean {
  return base.kind === "local" && base.local === local && proj.length === 0;
}

/**
 * Locals that hold the operands of the place as they are at the moment, for each that is
 * assigned at some other point, and the place in terms of them.
 */
export function pinned(fn: MirFn, place: Place, changes: (local: MirLocalId) => boolean, span: Span): { readonly before: readonly Let[]; readonly place: Place } {
  const before: Let[] = [];
  let at = place;
  for (const local of new Set(indexLocals(place))) {
    if (!changes(local)) continue;
    const from = localPlace(fn, local);
    const held = letValue(fn, fn.locals.get(local).name, from.ty, rv.use(op.read(from)), span);
    before.push(held);
    at = withIndex(at, local, op.read(localPlace(fn, held.local)));
  }
  return { before, place: at };
}

/** The block that holds the statement itself, and the position in it. */
export function locate(block: MirBlock, stmt: MirStmt): { readonly block: MirBlock; readonly at: number } {
  const found = find(block, stmt);
  assert(found !== null, "the statement is not in the body");
  return found;
}

function find(block: MirBlock, stmt: MirStmt): { readonly block: MirBlock; readonly at: number } | null {
  const at = block.stmts.indexOf(stmt);
  if (at >= 0) return { block, at };
  for (const other of block.stmts) {
    let found: ReturnType<typeof find> = null;
    forEachNestedBlock(other, (nested) => void (found ??= find(nested, stmt)));
    if (found !== null) return found;
  }
  return null;
}

export function replaceStmt(body: MirBlock, stmt: MirStmt, by: readonly MirStmt[]): void {
  const { block, at } = locate(body, stmt);
  block.stmts.splice(at, 1, ...by);
}

/** The statements of a body at the moment, so that a rewrite can change the body while it goes over them. */
export function statements(block: MirBlock): readonly MirStmt[] {
  const found: MirStmt[] = [];
  forEachStmt(block, (stmt) => void found.push(stmt));
  return found;
}
