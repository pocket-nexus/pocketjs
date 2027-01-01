/**
 * Reference locals that Rust does not let live where the program uses them. Such a local
 * is a second name for a place, so each use names the place itself and the local goes.
 * The place is the one of the declaration: its operands are locals nobody assigns again.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { rv } from "../../mir/construct.ts";
import type { MirStmt, Place } from "../../mir/nodes.ts";
import { forEachStmt } from "../../mir/visit.ts";
import { type Body, isDowncast, newLocal, type OwnershipContext } from "./context.ts";
import { replaceStmt, statements, substitute } from "./edit.ts";
import type { CallEffects } from "./effects.ts";
import { Flow, type Conflict } from "./flow.ts";
import { loopOverPositions, sortOutside } from "./loops.ts";
import { usesOf } from "./uses.ts";

/** Afterwards every reference local is one Rust accepts. Returns whether the body changed. */
export function resolveReferences(cx: OwnershipContext, body: Body, effects: CallEffects): boolean {
  for (let changed = false; ; changed = true) {
    const flow = new Flow(cx, body, effects);
    const conflict = mostCertain(flow.conflicts());
    if (conflict === null) return changed;
    give(cx, body, flow, conflict);
  }
}

/**
 * A reference that alone keeps a value from leaving its place makes the use of the value
 * a copy. Naming the place instead costs nothing. Returns whether the body changed.
 */
export function releaseValues(cx: OwnershipContext, body: Body, effects: CallEffects): boolean {
  const { fn, block } = body;
  const flow = new Flow(cx, body, effects);
  const declarations = new Map<MirLocalId, Extract<MirStmt, { readonly kind: "let" }>>();
  forEachStmt(block, (stmt) => void (stmt.kind === "let" && stmt.value?.kind === "ref" && declarations.set(stmt.local, stmt)));
  for (const stmt of statements(block)) {
    for (const { operand, role } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      const keepers = flow.keepers(operand.place, stmt).map(({ local }) => declarations.get(local));
      const [first] = keepers;
      if (first?.value?.kind !== "ref" || keepers.includes(undefined)) continue;
      nameInstead(body, first, first.value.place);
      return true;
    }
  }
  return false;
}

/** Making a reference conflicts only as long as the reference stays one. */
function mostCertain(conflicts: readonly Conflict[]): Conflict | null {
  return conflicts.find(({ creates }) => !creates) ?? conflicts[0] ?? null;
}

function give(cx: OwnershipContext, body: Body, flow: Flow, { stmt: at, loan: { local } }: Conflict): void {
  for (const stmt of statements(body.block)) {
    if (stmt.kind === "let" && stmt.local === local && stmt.value?.kind === "ref") return nameInstead(body, stmt, stmt.value.place);
    if (stmt.kind === "forEach" && stmt.item === local) return loopOverPositions(cx, body, stmt);
    if (stmt.kind === "sortBy" && (stmt.a === local || stmt.b === local)) return sortOutside(cx, body, stmt);
    if (stmt.kind !== "match") continue;
    for (const arm of stmt.arms) {
      if (!arm.binds.some((bind) => bind.local === local)) continue;
      arm.binds = arm.binds.filter((bind) => bind.local !== local);
      return substitute(body.fn, body.block, local, flow.aliases.declared(local));
    }
  }
  return cx.fail(`the reference _${local} is in the way of an access and has no place`, body.fn, at);
}

function nameInstead({ fn, block }: Body, declaration: Extract<MirStmt, { readonly kind: "let" }>, place: Place): void {
  const { local, span } = declaration;
  substitute(fn, block, local, place);
  // The declaration traps when the place does not exist, also where no use follows it.
  const { name, ty } = fn.locals.get(local);
  const checked: MirStmt[] = mayTrap(place) ? [{ kind: "let", local: newLocal(fn, { name, ty, span, binding: "ref" }), value: rv.ref(place), span }] : [];
  replaceStmt(block, declaration, checked);
}

function mayTrap({ proj }: Place): boolean {
  return proj.some((step) => isDowncast(step) || step.kind === "index");
}
