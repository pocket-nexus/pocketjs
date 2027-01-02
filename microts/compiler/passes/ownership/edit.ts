// Edits of a body the parts of the ownership pass have in common.

import type { MirLocalId } from "../../support/ids.ts";
import { type Span } from "../../support/span.ts";
import { op, rv } from "../../mir/construct.ts";
import { containsPlace, indexLocals } from "../../mir/dataflow-places.ts";
import type { MirBlock, MirFn, MirStmt, Operand, Place, Projection, Rvalue } from "../../mir/nodes.ts";
import { forEachPlace, forEachStmt, mapPlaces, rewriteBlock } from "../../mir/visit.ts";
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
  const names = new Substitution();
  names.add(local, by);
  names.apply(fn, block);
}

/** Places that stand for locals. A place can start at a local another one stands for. */
export class Substitution {
  private readonly places = new Map<MirLocalId, Place>();

  add(local: MirLocalId, by: Place): void {
    this.places.set(local, by);
  }

  /** The place in terms of the locals that stay. */
  of(place: Place): Place {
    let at = place;
    while (at.base.kind === "local") {
      const by = this.places.get(at.base.local);
      if (by === undefined) break;
      at = { base: by.base, proj: [...by.proj, ...at.proj], ty: place.ty };
    }
    return at;
  }

  apply(fn: MirFn, block: MirBlock): void {
    if (this.places.size > 0) forEachStmt(block, (stmt) => mapPlaces(stmt, fn, (place) => this.of(place)));
  }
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
  return withIndices(place, new Map([[from, by]]));
}

/** The same for several locals at once: an operand that comes in is not replaced again. */
export function withIndices(place: Place, by: ReadonlyMap<MirLocalId, Operand>): Place {
  const swap = (operand: Operand): Operand => {
    if (operand.kind === "const" || operand.place.base.kind !== "local" || operand.place.proj.length > 0) return operand;
    return by.get(operand.place.base.local) ?? operand;
  };
  const step = (at: Projection): Projection => (at.kind === "index" ? { kind: "index", index: swap(at.index) } : at.kind === "unit" ? { kind: "unit", instance: swap(at.instance) } : at);
  const { base } = place;
  return { ...place, base: base.kind === "cell" ? { ...base, instance: swap(base.instance) } : base, proj: place.proj.map(step) };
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

/**
 * Statements to add around others and to replace, collected while a part of the pass goes over
 * a body and made in one pass over it. An edit can name a statement another edit adds.
 */
export class Edits {
  private readonly before = new Map<MirStmt, MirStmt[]>();
  private readonly after = new Map<MirStmt, MirStmt[]>();
  private readonly instead = new Map<MirStmt, readonly MirStmt[]>();

  /** Right before the statement: what was added there earlier comes first. */
  insertBefore(stmt: MirStmt, ...added: readonly MirStmt[]): void {
    const known = this.before.get(stmt);
    if (known === undefined) this.before.set(stmt, [...added]);
    else known.push(...added);
  }

  /** Right after the statement: what was added there earlier comes last. */
  insertAfter(stmt: MirStmt, ...added: readonly MirStmt[]): void {
    this.after.set(stmt, [...added, ...(this.after.get(stmt) ?? [])]);
  }

  /** `by` does not have the statement itself. */
  replace(stmt: MirStmt, by: readonly MirStmt[]): void {
    this.instead.set(stmt, by);
  }

  /** Nothing is left to do afterwards. */
  apply(block: MirBlock): void {
    if (this.before.size + this.after.size + this.instead.size === 0) return;
    rewriteBlock(block, (stmt) => this.expand(stmt));
    for (const edits of [this.before, this.after, this.instead]) edits.clear();
  }

  private expand(stmt: MirStmt): readonly MirStmt[] {
    const all = (list: readonly MirStmt[] = []) => list.flatMap((each) => this.expand(each));
    const instead = this.instead.get(stmt);
    return [...all(this.before.get(stmt)), ...(instead === undefined ? [stmt] : all(instead)), ...all(this.after.get(stmt))];
  }
}

/** The statements of a body at the moment, so that a rewrite can change the body while it goes over them. */
export function statements(block: MirBlock): readonly MirStmt[] {
  const found: MirStmt[] = [];
  forEachStmt(block, (stmt) => void found.push(stmt));
  return found;
}

/** A local that is written after its declaration, or lent for writing. */
export function markMutable(fn: MirFn): void {
  if (fn.body === null) return;
  forEachStmt(fn.body, (stmt) =>
    forEachPlace(stmt, fn, ({ base }, access) => {
      if (base.kind !== "local" || (access !== "write" && access !== "readWrite" && access !== "borrowMut")) return;
      const local = fn.locals.get(base.local);
      if (local.binding === "value") local.mutable = true;
    }),
  );
}
