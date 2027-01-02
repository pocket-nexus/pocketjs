/**
 * A reference is exclusive only where something is written through it. The lowering makes
 * one for every object that the program writes under any name; a value that is a bitwise
 * copy is read out of its place, and the writes through a reference can have gone to the
 * place itself since.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import type { MirFn, MirStmt } from "../../mir/nodes.ts";
import { bindsOf, forEachStmt, lateBindingOf } from "../../mir/visit.ts";
import { accessesOf } from "./access.ts";
import { Aliases } from "./alias.ts";
import { type Body, type OwnershipContext, setBinding } from "./context.ts";

/**
 * Turns the exclusive references of the body that only readers use into shared ones. Before
 * the operands have a mode, a value that is no bitwise copy counts as taken from its place.
 * Returns whether there was one. The binding of a parameter is part of the signature and stays.
 */
export function weakenReferences(cx: OwnershipContext, body: Body): boolean {
  const { fn, block } = body;
  const made: { readonly stmt: MirStmt; readonly locals: readonly MirLocalId[] }[] = [];
  forEachStmt(block, (stmt) => {
    const locals = referencesOf(stmt).filter((local) => fn.locals.get(local).binding === "mut");
    if (locals.length > 0) made.push({ stmt, locals });
  });
  if (made.length === 0) return false;
  const written = writtenThrough(cx, body);
  let found = false;
  for (const { stmt, locals } of made) {
    const read = locals.filter((local) => !written.has(local));
    if (read.length === 0) continue;
    found = true;
    for (const local of read) setBinding(fn, local, "ref");
    share(fn, stmt);
  }
  return found;
}

/** The references a statement makes of places it names. What a call returns has the binding its callee gives it. */
function referencesOf(stmt: MirStmt): readonly MirLocalId[] {
  if (stmt.kind === "let") return stmt.value?.kind === "ref" ? [stmt.local] : [];
  if (stmt.kind === "forEach") return [stmt.item];
  if (stmt.kind === "match" || stmt.kind === "unwrap") return bindsOf(stmt).map(({ local }) => local);
  const bound = lateBindingOf(stmt);
  return bound === null ? [] : [bound.local];
}

/** The reference locals that lead to a place that is written, moved from, or lent for writing. */
function writtenThrough(cx: OwnershipContext, body: Body): ReadonlySet<MirLocalId> {
  const written = new Set<MirLocalId>();
  const aliases = new Aliases(cx, body);
  forEachStmt(body.block, (stmt) => {
    cx.work.count(1);
    const moves = (stmt.kind === "match" || stmt.kind === "unwrap") && bindsOf(stmt).some(({ local }) => {
      const { binding, ty } = body.fn.locals.get(local);
      return binding === "value" && !cx.copyable(ty);
    });
    for (const { storage, exclusive, creates, use } of accessesOf(cx, body, aliases, stmt)) {
      const takes = use?.role === "consume" && use.operand.kind === "read" && !cx.copyable(use.operand.place.ty);
      // What a reference is made for shows in its own uses, which lead through both.
      if (takes || (exclusive && (creates.length === 0 || moves))) for (const local of storage.via) written.add(local);
    }
  });
  return written;
}

/** The statement asks for its places as its references do now. */
function share(fn: MirFn, stmt: MirStmt): void {
  if ((stmt.kind === "let" || stmt.kind === "assign") && stmt.value?.kind === "ref") stmt.value = rv.ref(stmt.value.place);
  if (stmt.kind === "forEach" && stmt.source.kind === "borrowMut" && fn.locals.get(stmt.item).binding !== "mut") stmt.source = op.borrow(stmt.source.place);
}
