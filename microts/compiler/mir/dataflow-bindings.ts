// Which binding of a reference local that is declared without a value reaches a statement:
// a forward problem on the solver of dataflow.ts. The last binding on a path is the one that
// counts.

import type { MirLocalId } from "../support/ids.ts";
import { BitTree } from "./bit-tree.ts";
import { type ForwardResult, solveForward } from "./dataflow.ts";
import type { MirBlock, MirStmt, Place } from "./nodes.ts";
import { forEachStmt, type LateBinding, lateBindingOf } from "./walk.ts";

export interface BindingSite extends LateBinding {
  readonly stmt: MirStmt;
  /** The position among the bindings of the body. */
  readonly index: number;
}

export class LateBindings {
  private readonly sites = new Map<MirLocalId, BindingSite[]>();
  /** Null for a body without such a local. */
  private readonly reaching: ForwardResult<BitTree> | null;

  constructor(body: MirBlock) {
    const owners = new Map<MirStmt, BindingSite>();
    forEachStmt(body, (stmt) => {
      const bound = lateBindingOf(stmt);
      if (bound === null) return;
      const site = { ...bound, stmt, index: owners.size };
      owners.set(stmt, site);
      const known = this.sites.get(bound.local);
      if (known === undefined) this.sites.set(bound.local, [site]);
      else known.push(site);
    });
    this.reaching = owners.size === 0 ? null : this.solve(body, owners);
  }

  /** The locals with a binding, in the order of their first one. */
  locals(): Iterable<MirLocalId> {
    return this.sites.keys();
  }

  /** Every binding of the local, in the order of the statements. Empty for any other local. */
  of(local: MirLocalId): readonly BindingSite[] {
    return this.sites.get(local) ?? [];
  }

  /** When control is at `at`, the local can name what the binding gave it. The binding reaches its own statement. */
  reaches(site: BindingSite, at: MirStmt): boolean {
    return site.stmt === at || this.isBefore(site, at);
  }

  /** The same for the moment the statement reads its places: a binding does not count for the place it names itself. */
  isBefore({ index }: BindingSite, at: MirStmt): boolean {
    return this.reaching?.before(at)?.has(index) === true;
  }

  private solve(body: MirBlock, owners: ReadonlyMap<MirStmt, BindingSite>): ForwardResult<BitTree> {
    return solveForward<BitTree>(body, {
      start: () => new BitTree(owners.size),
      copy: (state) => state.clone(),
      join: (into, from) => into.unionWith(from),
      stmt: (stmt, state) => {
        const site = owners.get(stmt);
        if (site !== undefined) {
          for (const { index } of this.of(site.local)) state.clear(index);
          state.set(site.index);
        }
        // In another turn of a loop the declaration runs again.
        if (stmt.kind === "let") for (const { index } of this.of(stmt.local)) state.clear(index);
      },
    });
  }
}

/** The part of `outer` that `inner` is of the local it starts at. */
export function below(outer: Place, inner: Place): Place {
  return { base: outer.base, proj: [...outer.proj, ...inner.proj], ty: inner.ty };
}
