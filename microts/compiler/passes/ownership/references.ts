/**
 * Reference locals that Rust does not let live where the program uses them. Such a local
 * is a second name for a place, so each use names the place itself and the local goes.
 * The place is the one of the declaration: its operands are locals nobody assigns again.
 */

import type { CapId, MirLocalId } from "../../support/ids.ts";
import { rv } from "../../mir/construct.ts";
import type { MirStmt, Place } from "../../mir/nodes.ts";
import { mayTrap, newLocal, type OwnershipContext } from "./context.ts";
import { Edits, type Let, Substitution } from "./edit.ts";
import type { Conflict, Flow } from "./flow.ts";
import type { Flows } from "./flows.ts";
import type { Loan } from "./lending.ts";
import { loopOverPositions, sortOutside } from "./loops.ts";
import { usesOf } from "./uses.ts";

/** Afterwards every reference local is one Rust accepts. Returns whether the body changed. */
export function resolveReferences(cx: OwnershipContext, flows: Flows): boolean {
  for (let changed = false; ; changed = true) {
    const flow = flows.now;
    const conflicts = together(flow.conflicts());
    if (conflicts.length === 0) return changed;
    const naming = new Naming(cx, flow);
    for (const conflict of conflicts) naming.give(conflict);
    naming.apply();
    flows.changed();
  }
}

/**
 * A reference that alone keeps a value from leaving its place makes the use of the value
 * a copy. Naming the place instead costs nothing. Returns whether the body changed.
 *
 * What keeps one value keeps it until all its references are gone, whatever happens to
 * those of other values. So one round takes the first reference of each value.
 */
export function releaseValues(cx: OwnershipContext, flows: Flows): boolean {
  const flow = flows.now;
  const { fn } = flow.body;
  const naming = new Naming(cx, flow);
  const named = new Set<MirLocalId>();
  for (const stmt of flow.layout.statements) {
    for (const { operand, role, index } of usesOf(cx, fn, stmt)) {
      if (role !== "consume" || operand.kind === "const") continue;
      const keepers = flow.keepers(operand.place, stmt, index).map(({ local }) => local);
      const declarations = keepers.map((local) => naming.declarationOf(local));
      const [first] = declarations;
      if (first === undefined || declarations.includes(undefined) || keepers.some((local) => named.has(local))) continue;
      naming.name(first);
      named.add(first.local);
    }
  }
  if (named.size === 0) return false;
  naming.apply();
  flows.changed();
  return true;
}

/**
 * The conflicts one round resolves. A use of a place that is in the way of a reference stays
 * one when another reference goes: then it names the same place in another way. The making of
 * a reference conflicts only as long as the reference stays one. So these come last, one for
 * each storage: references into different storages have nothing to do with each other.
 */
function together(conflicts: readonly Conflict[]): readonly Conflict[] {
  const certain = conflicts.filter(({ creates }) => !creates);
  if (certain.length > 0) return certain;
  const locals = new Set<MirLocalId>();
  const caps = new Set<CapId>();
  return conflicts.filter(({ loan: { storage: { place: { base } } } }) => {
    if (base.kind === "local") return !locals.has(base.local) && locals.add(base.local);
    if (base.kind === "cap") return !caps.has(base.cap) && caps.add(base.cap);
    return true;
  });
}

/** Reference locals that go, and the places that stand where they were used. */
class Naming {
  private readonly edits = new Edits();
  private readonly names = new Substitution();
  private readonly done = new Set<MirLocalId>();

  constructor(
    private readonly cx: OwnershipContext,
    private readonly flow: Flow,
  ) {}

  declarationOf(local: MirLocalId): (Let & { readonly value: Ref }) | undefined {
    const stmt = this.flow.layout.declarationOf(local)?.stmt;
    return stmt !== undefined && isRef(stmt) ? stmt : undefined;
  }

  give({ stmt: at, loan: { local } }: { readonly stmt: MirStmt; readonly loan: Loan }): void {
    if (this.done.has(local)) return;
    this.done.add(local);
    const { cx, flow: { aliases, body, layout } } = this;
    const stmt = layout.declarationOf(local)?.stmt;
    if (stmt !== undefined && isRef(stmt)) return this.name(stmt);
    if (stmt?.kind === "forEach") return this.edits.replace(stmt, loopOverPositions(cx, body, stmt));
    if (stmt?.kind === "sortBy") return sortOutside(cx, body, stmt, this.edits);
    if (stmt?.kind !== "match") return cx.fail(`the reference _${local} is in the way of an access and has no place`, body.fn, at);
    for (const arm of stmt.arms) arm.binds = arm.binds.filter((bind) => bind.local !== local);
    this.names.add(local, aliases.declared(local));
  }

  name(declaration: Let & { readonly value: Ref }): void {
    const { fn } = this.flow.body;
    const { local, span } = declaration;
    const place = this.names.of(declaration.value.place);
    this.names.add(local, place);
    // The declaration traps when the place does not exist, also where no use follows it.
    const { name, ty } = fn.locals.get(local);
    const checked: MirStmt[] = mayTrap(place) ? [{ kind: "let", local: newLocal(fn, { name, ty, span, binding: "ref" }), value: rv.ref(place), span }] : [];
    this.edits.replace(declaration, checked);
  }

  apply(): void {
    const { fn, block } = this.flow.body;
    this.edits.apply(block);
    this.names.apply(fn, block);
  }
}

type Ref = { readonly kind: "ref"; readonly place: Place; readonly mutable: boolean };

function isRef(stmt: MirStmt): stmt is Let & { readonly value: Ref } {
  return stmt.kind === "let" && stmt.value?.kind === "ref";
}
