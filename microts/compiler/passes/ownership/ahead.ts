/**
 * A value that is given away while later statements still read bitwise parts of it:
 * `list.push(item); last = item.id`. The parts are read into locals before the value
 * leaves, so it moves where it would else be copied.
 *
 * This holds for a value in a local that nothing writes after it has been given away. The
 * parts are fields, which are read without a trap, and the lengths of arrays.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { samePlace } from "../../mir/dataflow-places.ts";
import type { MirStmt, Operand, Place, Rvalue } from "../../mir/nodes.ts";
import { rvalueOf } from "../../mir/visit.ts";
import { type Body, localPlace, type OwnershipContext, rootLocal } from "./context.ts";
import { insertBefore, type Let, letValue } from "./edit.ts";
import type { Flow } from "./flow.ts";
import type { Flows } from "./flows.ts";
import type { Position } from "./layout.ts";
import { mapUses, usesOf } from "./uses.ts";

export function readAhead(cx: OwnershipContext, body: Body, flows: Flows): void {
  while (readRoundAhead(cx, body, flows)) flows.changed();
}

/**
 * Values in different locals have nothing to do with each other, so one round takes the
 * first use of each local. Returns whether the body changed.
 */
function readRoundAhead(cx: OwnershipContext, body: Body, flows: Flows): boolean {
  const flow = flows.now;
  const moved = new Map<MirLocalId, { readonly stmt: MirStmt; readonly later: readonly Part[] }>();
  for (const stmt of flow.layout.statements) {
    for (const { operand, role, index } of usesOf(cx, body.fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      const given = flow.aliases.resolve(operand.place).place;
      const root = rootLocal(given);
      if (root === null || moved.has(root) || !flow.waitsForReads(operand.place, stmt, index)) continue;
      const later = laterReads(flow, stmt, given, root);
      if (later !== null) moved.set(root, { stmt, later });
    }
  }
  const before = new Map<MirStmt, MirStmt[]>();
  for (const { stmt, later } of moved.values()) {
    const held = before.get(stmt) ?? [];
    held.push(...readInto(cx, body, later, stmt));
    before.set(stmt, held);
  }
  if (before.size > 0) insertBefore(body.block, (stmt) => before.get(stmt) ?? []);
  return before.size > 0;
}

/** A read of a part that needs nothing but the bits of it. */
interface Part {
  readonly stmt: MirStmt;
  readonly place: Place;
  /** The position of the operand. Null where the statement takes the length of the place. */
  readonly index: number | null;
}

/**
 * Every use of the value after the statement. Null when there is none to move, and when one
 * of them needs more than a part or writes the value. Null also for a statement in a loop the
 * local is declared outside of: it runs again for the same value.
 */
function laterReads(flow: Flow, stmt: MirStmt, given: Place, root: MirLocalId): readonly Part[] | null {
  const from = flow.layout.of(stmt);
  const scope = from === undefined ? null : scopeOf(flow, from, root);
  if (from === undefined || scope === null) return null;
  const whole = { place: given, via: [], below: [], bound: [] };
  const parts: Part[] = [];
  for (const { stmt: other, access } of flow.accessesOfLocal(root, from.last)) {
    const at = flow.layout.of(other);
    if (at === undefined || at.first > scope) break;
    if (!flow.overlap(access.storage, whole)) continue;
    // On the paths around the block of the statement the value is still there, and the parts would not be.
    if (!flow.layout.isIn(at, from.block)) return null;
    const { storage, effect, use } = access;
    const isField = storage.via.length === 0 && storage.place.proj.every(({ kind }) => kind === "field" || kind === "tupleField" || kind === "inner");
    if (!isField || use === null || (use.role !== "copy" && effect !== "length")) return null;
    parts.push({ stmt: other, place: storage.place, index: effect === "length" ? null : use.index });
  }
  return parts.length > 0 ? parts : null;
}

/** The number of the last statement at which the local is in scope. Null when a loop runs the statement again for one value of the local. */
function scopeOf({ body, layout }: Flow, from: Position, local: MirLocalId): number | null {
  const declaration = layout.declarationOf(local);
  let at = from;
  // A `let` declares for the rest of its block, every other statement but an `unwrap` for the blocks inside it.
  while (at.block !== declaration?.block || declaration.stmt.kind !== "let") {
    if (at.parent === null) return declaration === undefined && body.fn.params.includes(local) ? layout.statements.length : null;
    at = at.parent;
    if (at === declaration) return at.last;
    if (at.stmt.kind === "loop" || at.stmt.kind === "forRange" || at.stmt.kind === "forEach" || at.stmt.kind === "sortBy") return null;
  }
  return at.parent?.last ?? layout.statements.length;
}

interface Held {
  readonly place: Place;
  /** What is asked about the place. Null for the value it has. */
  readonly size: Size | null;
  readonly value: Let;
}

/** The length or the capacity of an array. The program can ask for one of them in two types. */
type Size = Extract<Rvalue, { readonly kind: "rt" }>;

/** Each part once, in a local that takes its place. */
function readInto(cx: OwnershipContext, { fn }: Body, parts: readonly Part[], { span }: MirStmt): readonly MirStmt[] {
  const held: Held[] = [];
  const holder = ({ stmt, place, index }: Part): Operand => {
    const asked = index === null ? rvalueOf(stmt) : null;
    const size = asked?.kind === "rt" ? asked : null;
    let known = held.find((other) => other.size?.op === size?.op && other.size?.ty === size?.ty && samePlace(other.place, place));
    if (known === undefined) {
      const value = size === null ? letValue(fn, "part", place.ty, rv.use(op.read(place)), span) : letValue(fn, "length", size.ty, rv.rt(size.op, [op.read(place)], size.ty), span);
      held.push((known = { place, size, value }));
    }
    return op.read(localPlace(fn, known.value.local));
  };
  for (const part of parts) {
    const { stmt, index } = part;
    if (index !== null) mapUses(cx, fn, stmt, (use) => (use.index === index ? holder(part) : use.operand));
    else if (stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval") stmt.value = rv.use(holder(part));
  }
  return held.map(({ value }) => value);
}
