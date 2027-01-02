// The storage a reference points to outlives it. A reference declared with its place is
// declared in the scope of the place. One that is bound later can be declared outside the
// scope of the value it names, so each use that the binding reaches is looked at.

import type { MirLocalId } from "../support/ids.ts";
import type { BindingSite } from "./dataflow-bindings.ts";
import type { MirBlock, MirStmt } from "./nodes.ts";
import type { OwnedContext } from "./verify-owned-report.ts";
import type { OwnedNames } from "./verify-owned-names.ts";
import { bindsOf, forEachDeclaredLocal, forEachNestedBlock, forEachPlace, forEachStmt } from "./walk.ts";

export function checkOutlives(cx: OwnedContext, names: OwnedNames): void {
  const { fn, body, late } = names;
  let scopes: ReadonlyMap<MirLocalId, MirBlock> | null = null;
  for (const local of late.locals()) {
    for (const site of late.of(local)) {
      for (const { base } of names.storagesAt(site.place, site.stmt)) {
        if (base.kind !== "local" || fn.params.includes(base.local)) continue;
        scopes ??= scopesIn(body);
        const scope = scopes.get(base.local);
        if (scope === undefined || scope === body) continue;
        const use = usedOutside(names, site, scope);
        if (use !== null) cx.report("owned-outlives", `the reference _${local} names a part of _${base.local}, which is out of scope here`, fn, use);
      }
    }
  }
}

/** The block each local is declared in, or declared for. */
function scopesIn(body: MirBlock): ReadonlyMap<MirLocalId, MirBlock> {
  const scopes = new Map<MirLocalId, MirBlock>();
  const visit = (block: MirBlock) => {
    for (const stmt of block.stmts) {
      if (stmt.kind === "match") for (const arm of stmt.arms) for (const { local } of arm.binds) scopes.set(local, arm.body);
      else if (stmt.kind === "unwrap") for (const { local } of bindsOf(stmt)) scopes.set(local, block);
      else {
        let inner = block;
        forEachNestedBlock(stmt, (nested) => void (inner = nested));
        forEachDeclaredLocal(stmt, (local) => void scopes.set(local, inner));
      }
      forEachNestedBlock(stmt, visit);
    }
  };
  visit(body);
  return scopes;
}

/** The first statement outside the block that uses the local, or a reference derived from it, as the binding left it. */
function usedOutside(names: OwnedNames, site: BindingSite, scope: MirBlock): MirStmt | null {
  const inside = new Set<MirStmt>();
  forEachStmt(scope, (stmt) => void inside.add(stmt));
  let found: MirStmt | null = null;
  forEachStmt(names.body, (stmt) => {
    if (found !== null || inside.has(stmt) || !names.late.reaches(site, stmt)) return;
    let uses = names.isLiveAfter(stmt, site.local);
    forEachPlace(stmt, names.fn, (place, access) => void (uses ||= access !== "name" && names.namesAt(place, stmt).includes(site.local)));
    if (uses) found = stmt;
  });
  return found;
}
