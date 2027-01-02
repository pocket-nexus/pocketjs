/**
 * A reference whose referent a later statement needs as a value of its own. Where the
 * place can give its value away the local takes it, and no use copies it: the local of a
 * `let`, the item of a loop, and the binds of an arm.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { MatchArm, MirStmt, Place } from "../../mir/nodes.ts";
import { project } from "../../mir/place.ts";
import { forEachStmt } from "../../mir/visit.ts";
import { payloadStep } from "./alias.ts";
import { type Body, localPlace, type OwnershipContext, setBinding } from "./context.ts";
import { Edits, letValue } from "./edit.ts";
import type { Flow } from "./flow.ts";
import type { Flows } from "./flows.ts";
import { usesOf } from "./uses.ts";

/**
 * All decisions of one round follow from the body as it is, and then all changes are made.
 * A reference that becomes an owner takes uses away from the place it named and adds none,
 * so it is in the way of no other one of the round. One that is derived from it names
 * another storage afterwards and waits for the next round.
 */
export function takeOwnership(cx: OwnershipContext, body: Body, flows: Flows): void {
  while (takeRound(cx, body, flows)) flows.changed();
}

/** What makes a local the owner of its value. */
type Change = (edits: Edits) => void;

function takeRound(cx: OwnershipContext, body: Body, flows: Flows): boolean {
  const flow = flows.now;
  const consumed = consumedThrough(cx, body, flow);
  const owners = new Set<MirLocalId>();
  const changes: Change[] = [];
  const own = (local: MirLocalId, from: Place, decide: () => Change | null) => {
    if (flow.aliases.resolve(from).via.some((other) => owners.has(other))) return;
    const change = decide();
    if (change === null) return;
    owners.add(local);
    changes.push(change);
  };
  for (const stmt of flow.layout.statements) {
    if (stmt.kind === "let" && stmt.value?.kind === "ref" && consumed.has(stmt.local)) own(stmt.local, stmt.value.place, () => ownLet(flow, stmt));
    if (stmt.kind === "forEach" && stmt.source.kind !== "const" && consumed.has(stmt.item)) own(stmt.item, stmt.source.place, () => ownItem(flow, stmt));
    if (stmt.kind !== "match") continue;
    for (const arm of stmt.arms) for (const { local } of arm.binds) own(local, stmt.scrutinee, () => ownBind(cx, flow, stmt, arm, local, consumed.has(local)));
  }
  const edits = new Edits();
  for (const change of changes) change(edits);
  edits.apply(body.block);
  return changes.length > 0;
}

/** The shared references through which the body takes a value. */
function consumedThrough(cx: OwnershipContext, { fn, block }: Body, flow: Flow): ReadonlySet<MirLocalId> {
  const consumed = new Set<MirLocalId>();
  forEachStmt(block, (stmt) => {
    for (const { operand, role } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      for (const local of flow.aliases.resolve(operand.place).via) if (fn.locals.get(local).binding === "ref") consumed.add(local);
    }
  });
  return consumed;
}

function ownLet(flow: Flow, stmt: Extract<MirStmt, { readonly kind: "let" }>): Change | null {
  if (stmt.value?.kind !== "ref" || !flow.isStable(stmt.local)) return null;
  const { place } = stmt.value;
  if (flow.give(place, { kind: "after", stmt }, { ignore: stmt.local }) === null) return null;
  return () => {
    stmt.value = rv.use(op.read(place));
    setBinding(flow.body.fn, stmt.local, "value");
  };
}

function ownItem(flow: Flow, loop: Extract<MirStmt, { readonly kind: "forEach" }>): Change | null {
  if (loop.source.kind === "const" || flow.give(loop.source.place, { kind: "after", stmt: loop }, { ignore: loop.item }) === null) return null;
  return () => setBinding(flow.body.fn, loop.item, "value");
}

/** A part that is a bitwise copy is bound by value wherever that means the same. */
function ownBind(cx: OwnershipContext, flow: Flow, stmt: Extract<MirStmt, { readonly kind: "match" }>, arm: MatchArm, local: MirLocalId, isConsumed: boolean): Change | null {
  const { fn } = flow.body;
  const { binding, ty } = fn.locals.get(local);
  const bind = arm.binds.find((each) => each.local === local);
  if (binding !== "ref" || bind === undefined) return null;
  const own = () => setBinding(fn, local, "value");
  if (cx.copyable(ty)) return flow.isStable(local) ? own : null;
  if (!isConsumed || !flow.isStable(local)) return null;
  const part = project(cx.env(fn), stmt.scrutinee, payloadStep(arm.pattern, bind.field));
  const given = flow.give(part, { kind: "entry", stmt, block: arm.body }, { ignore: local });
  if (given?.how !== "move") return ownTaken(flow, stmt, local);
  const scrutinee = { ...given.place, proj: given.place.proj.slice(0, -1), ty: stmt.scrutinee.ty };
  return () => {
    stmt.scrutinee = scrutinee;
    own();
  };
}

/**
 * The value around the payload leaves its storage before the match, and the payload leaves
 * the value. An absence that is taken leaves itself behind, so its arm can read the storage.
 */
function ownTaken(flow: Flow, stmt: Extract<MirStmt, { readonly kind: "match" }>, local: MirLocalId): Change | null {
  const { scrutinee, span } = stmt;
  const ways = stmt.arms.filter(({ pattern }) => pattern.kind !== "none").map(({ body: block }) => flow.give(scrutinee, { kind: "entry", stmt, block }, { ignore: local }));
  const [way] = ways;
  if (way === undefined || way === null || !ways.every((each) => each?.how === "take")) return null;
  return (edits) => {
    const { fn } = flow.body;
    const held = letValue(fn, "taken", scrutinee.ty, rv.take(way.place), span);
    stmt.scrutinee = localPlace(fn, held.local);
    setBinding(fn, local, "value");
    edits.insertBefore(stmt, held);
  };
}
