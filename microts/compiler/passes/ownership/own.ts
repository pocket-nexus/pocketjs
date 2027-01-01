/**
 * A reference whose referent a later statement needs as a value of its own. Where the
 * place can give its value away the local takes it, and no use copies it: the local of a
 * `let`, the item of a loop, and the binds of an arm.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { MatchArm, MirStmt } from "../../mir/nodes.ts";
import { project } from "../../mir/place.ts";
import { forEachStmt } from "../../mir/visit.ts";
import { payloadStep } from "./alias.ts";
import { type Body, type OwnershipContext, setBinding } from "./context.ts";
import type { CallEffects } from "./effects.ts";
import { statements } from "./edit.ts";
import { Flow } from "./flow.ts";
import { usesOf } from "./uses.ts";

export function takeOwnership(cx: OwnershipContext, body: Body, effects: CallEffects): void {
  for (let changed = true; changed; ) {
    changed = false;
    let flow = new Flow(cx, body, effects);
    let consumed = consumedThrough(cx, body, flow);
    const own = (take: () => boolean) => {
      if (!take()) return;
      changed = true;
      flow = new Flow(cx, body, effects);
      consumed = consumedThrough(cx, body, flow);
    };
    for (const stmt of statements(body.block)) {
      if (stmt.kind === "let") own(() => consumed.has(stmt.local) && ownLet(flow, stmt));
      if (stmt.kind === "forEach") own(() => consumed.has(stmt.item) && ownItem(flow, stmt));
      if (stmt.kind !== "match") continue;
      for (const arm of stmt.arms) for (const { local } of arm.binds) own(() => ownBind(cx, flow, stmt, arm, local, consumed.has(local)));
    }
  }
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

function ownLet(flow: Flow, stmt: Extract<MirStmt, { readonly kind: "let" }>): boolean {
  if (stmt.value?.kind !== "ref" || !flow.isStable(stmt.local)) return false;
  const { place } = stmt.value;
  if (flow.give(place, { kind: "after", stmt }, stmt.local) === null) return false;
  stmt.value = rv.use(op.read(place));
  setBinding(flow.body.fn, stmt.local, "value");
  return true;
}

function ownItem(flow: Flow, loop: Extract<MirStmt, { readonly kind: "forEach" }>): boolean {
  if (loop.source.kind === "const" || flow.give(loop.source.place, { kind: "after", stmt: loop }, loop.item) === null) return false;
  setBinding(flow.body.fn, loop.item, "value");
  return true;
}

/** A part that is a bitwise copy is bound by value wherever that means the same. */
function ownBind(cx: OwnershipContext, flow: Flow, stmt: Extract<MirStmt, { readonly kind: "match" }>, arm: MatchArm, local: MirLocalId, isConsumed: boolean): boolean {
  const { fn } = flow.body;
  const { binding, ty } = fn.locals.get(local);
  const bind = arm.binds.find((each) => each.local === local);
  if (binding !== "ref" || bind === undefined || !flow.isStable(local)) return false;
  if (!cx.copyable(ty)) {
    if (!isConsumed) return false;
    const part = project(cx.env(fn), stmt.scrutinee, payloadStep(arm.pattern, bind.field));
    const given = flow.give(part, { kind: "entry", stmt, block: arm.body }, local);
    if (given?.how !== "move") return false;
    stmt.scrutinee = { ...given.place, proj: given.place.proj.slice(0, -1), ty: stmt.scrutinee.ty };
  }
  setBinding(fn, local, "value");
  return true;
}
