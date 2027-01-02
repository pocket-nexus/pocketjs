// Why a value is copied, when it can not leave its place. The definitions are those of `CloneReason`.

import type { MirLocalId } from "../../support/ids.ts";
import type { CloneReason, MirBlock, MirStmt, Place } from "../../mir/nodes.ts";
import { forEachDeclaredLocal, forEachNestedBlock } from "../../mir/visit.ts";
import type { Storage } from "./alias.ts";
import type { Body } from "./context.ts";
import type { Flow } from "./flow.ts";

export class Reasons {
  private readonly loops: LoopNesting;

  constructor(private readonly flow: Flow) {
    this.loops = new LoopNesting(flow.body);
  }

  /** `written` are the places the statement that needs the value lends for writing. */
  of(stmt: MirStmt, place: Place, written: readonly Place[]): CloneReason {
    const { flow } = this;
    const source = flow.aliases.resolve(place);
    if (written.some((other) => flow.overlap(flow.aliases.resolve(other), source))) return "call-overlap";
    if (source.via.some((local) => this.loops.isItem(local))) return "collect-from-borrow";
    const isSnapshot = stmt.kind === "let" && (stmt.value?.kind === "use" || stmt.value?.kind === "clone");
    if (isSnapshot && source.place.base.kind === "cap" && !flow.keeps(source, stmt.local)) return "cell-snapshot";
    if (!this.isOwn(source)) return "borrowed-source";
    const { base } = source.place;
    if (base.kind === "local" && this.loops.isOutside(stmt, base.local)) return "loop-carried";
    return "live-after-consume";
  }

  /** The value is in a local, where nothing but a later use keeps it from leaving. */
  private isOwn({ place: { base, proj } }: Storage): boolean {
    return base.kind === "local" && this.flow.body.fn.locals.get(base.local).binding === "value" && !proj.some(({ kind }) => kind === "index");
  }
}

/** The loops around each statement and each declaration. */
class LoopNesting {
  private readonly around = new Map<MirStmt, readonly MirStmt[]>();
  private readonly declared = new Map<MirLocalId, readonly MirStmt[]>();
  private readonly items = new Set<MirLocalId>();

  constructor({ block }: Body) {
    this.visit(block, []);
  }

  isItem(local: MirLocalId): boolean {
    return this.items.has(local);
  }

  /** A loop around the statement runs several times for one value of the local. */
  isOutside(stmt: MirStmt, local: MirLocalId): boolean {
    const declared = this.declared.get(local) ?? [];
    return (this.around.get(stmt) ?? []).some((loop) => !declared.includes(loop));
  }

  private visit(block: MirBlock, loops: readonly MirStmt[]): void {
    for (const stmt of block.stmts) {
      this.around.set(stmt, loops);
      if (stmt.kind === "forEach") this.items.add(stmt.item);
      const inside = stmt.kind === "loop" || stmt.kind === "forRange" || stmt.kind === "forEach" || stmt.kind === "sortBy" ? [...loops, stmt] : loops;
      forEachDeclaredLocal(stmt, (local) => void this.declared.set(local, inside));
      forEachNestedBlock(stmt, (nested) => this.visit(nested, inside));
    }
  }
}
