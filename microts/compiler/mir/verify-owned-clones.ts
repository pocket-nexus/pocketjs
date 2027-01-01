/**
 * The reason of every copy, from the definitions of `CloneReason`. A copy for a later use
 * needs one: when nothing reads the source again, the value could have moved.
 */

import { unreachable } from "../support/assert.ts";
import type { MirLocalId } from "../support/ids.ts";
import { PlaceLiveness, type StorageAccess } from "./dataflow-live.ts";
import type { CloneReason, MirBlock, MirStmt, Place, Rvalue } from "./nodes.ts";
import { placesOverlap } from "./place.ts";
import type { OwnedContext } from "./verify-owned-report.ts";
import { handedOver, type OwnedNames } from "./verify-owned-names.ts";
import { CallTouches } from "./verify-reach.ts";
import { calleesOf } from "./verify-refs.ts";
import { rtOpInfo } from "./rtops.ts";
import { forEachDeclaredLocal, forEachNestedBlock, forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

interface Copy {
  readonly stmt: MirStmt;
  readonly reason: CloneReason;
  readonly source: Place;
}

export function checkClones(cx: OwnedContext, names: OwnedNames): void {
  const copies: Copy[] = [];
  forEachStmt(names.body, (stmt) => {
    const value = rvalueOf(stmt);
    if (value?.kind === "clone" && value.value.kind !== "const") copies.push({ stmt, reason: value.reason, source: value.value.place });
  });
  if (copies.length === 0) return;
  const reasons = new Reasons(cx, names, copies.map(({ source }) => source));
  for (const copy of copies) {
    const problem = reasons.problem(copy);
    if (problem !== null) cx.report("owned-clone-reason", `a copy for the reason ${copy.reason}, but ${problem}`, names.fn, copy.stmt);
  }
}

class Reasons {
  private readonly liveness: PlaceLiveness;
  private readonly calls: CallTouches;
  /** The loops around each statement, and around each declaration. */
  private readonly around = new Map<MirStmt, readonly MirStmt[]>();
  private readonly declared = new Map<MirLocalId, readonly MirStmt[]>();

  constructor(
    private readonly cx: OwnedContext,
    private readonly names: OwnedNames,
    sources: readonly Place[],
  ) {
    const { fn, body } = names;
    this.calls = new CallTouches(cx.program, rtOpInfo);
    const queries = sources.flatMap((source) => {
      const storage = names.storage(source);
      return [storage, ...wholes(storage)];
    });
    this.liveness = new PlaceLiveness(fn, body, { accesses: (stmt) => this.accesses(stmt), outlives: ({ base }) => base.kind !== "local" || fn.locals.get(base.local).binding !== "value" }, queries);
    this.nest(body, []);
  }

  problem({ stmt, reason, source }: Copy): string | null {
    const { names } = this;
    const { locals } = names.fn;
    const storage = names.storage(source);
    const { base, proj } = storage;
    const inValue = base.kind === "local" && locals.get(base.local).binding === "value";
    switch (reason) {
      case "borrowed-source":
        return !inValue || names.names(source).length > 0 || proj.some(({ kind }) => kind === "index") ? null : "the source is a local that owns its value";
      case "live-after-consume":
        return this.isLive(stmt, storage) ? null : "nothing reads the source again";
      case "loop-carried": {
        if (base.kind !== "local" || !inValue) return "the source is no value local";
        const outer = this.declared.get(base.local) ?? [];
        if (!(this.around.get(stmt) ?? []).some((loop) => !outer.includes(loop))) return "no loop runs between the declaration of the source and the copy";
        return this.isLive(stmt, storage) ? null : "no later turn reads the source";
      }
      case "call-overlap":
        return this.isPassedBesideSource(stmt, source) ? null : "no statement uses the copy and takes the source for itself";
      case "collect-from-borrow":
        return names.names(source).some((local) => this.isElement(local)) ? null : "the source is no element of an array a loop borrows";
      case "cell-snapshot":
        if (base.kind !== "cap") return "the source is in no cell";
        return stmt.kind === "let" && this.isWrittenWhile(stmt.local, storage) ? null : "the cell is not written while the copy is in use";
      case "row-item":
        return stmt.kind === "assign" && this.isRowItem(stmt.place) ? null : "the copy is not stored as the item of a row";
      default:
        return unreachable(reason, "reason");
    }
  }

  /** The value, or the whole a downcast took it out of, is used later, or a reference in use or a loop around the copy borrows it. */
  private isLive(stmt: MirStmt, storage: Place): boolean {
    const running = (this.around.get(stmt) ?? []).flatMap((loop) => (loop.kind === "forEach" ? [loop.item] : []));
    if ([...this.names.liveAt(stmt), ...running].some((local) => this.names.clashWith(storage, local))) return true;
    return [storage, ...wholes(storage)].some((place) => this.liveness.afterValue(stmt, place));
  }

  private accesses(stmt: MirStmt): readonly StorageAccess[] {
    const found: StorageAccess[] = [];
    forEachPlace(stmt, this.names.fn, (place, access) => void found.push({ place: this.names.storage(place), effect: access === "write" ? "write" : "read" }));
    return found;
  }

  private isPassedBesideSource(copy: MirStmt, source: Place): boolean {
    if (copy.kind !== "let") return false;
    let found = false;
    forEachStmt(this.names.body, (stmt) => {
      let uses = false;
      let takes = false;
      forEachPlace(stmt, this.names.fn, (place, access) => {
        uses ||= place.base.kind === "local" && place.base.local === copy.local;
        takes ||= (access === "borrowMut" || access === "readWrite") && this.names.clash(place, source);
      });
      const { base } = this.names.storage(source);
      takes ||= base.kind === "cap" && handedOver(this.cx.program, stmt).get(base.cap) === "exclusive";
      found ||= uses && takes;
    });
    return found;
  }

  private isElement(local: MirLocalId): boolean {
    let found = false;
    forEachStmt(this.names.body, (stmt) => void (found ||= stmt.kind === "forEach" && stmt.item === local));
    return found;
  }

  private isWrittenWhile(local: MirLocalId, storage: Place): boolean {
    let found = false;
    forEachStmt(this.names.body, (stmt) => {
      if (found || !this.names.isLiveAfter(stmt, local)) return;
      forEachPlace(stmt, this.names.fn, (place, access) => {
        const writes = access === "write" || access === "readWrite" || (access === "borrowMut" && rvalueOf(stmt)?.kind !== "ref");
        found ||= writes && placesOverlap(this.names.storage(place), storage);
      });
      found ||= this.calledFrom(rvalueOf(stmt)).some((touched) => placesOverlap(touched, storage));
    });
    return found;
  }

  private calledFrom(value: Rvalue | null): readonly Place[] {
    const callees = value === null ? [] : calleesOf(value);
    return callees.flatMap((callee) => this.calls.of(callee).flatMap(({ place, writes }) => (writes ? [place] : [])));
  }

  private isRowItem({ proj }: Place): boolean {
    const last = proj.at(-1);
    return last?.kind === "cell" && this.cx.program.cells.get(last.cell).kind.kind === "rowItem";
  }

  private nest(block: MirBlock, loops: readonly MirStmt[]): void {
    for (const stmt of block.stmts) {
      this.around.set(stmt, loops);
      const inside = stmt.kind === "loop" || stmt.kind === "forRange" || stmt.kind === "forEach" || stmt.kind === "sortBy" ? [...loops, stmt] : loops;
      forEachDeclaredLocal(stmt, (local) => void this.declared.set(local, inside));
      forEachNestedBlock(stmt, (nested) => this.nest(nested, inside));
    }
  }
}

/** The values a payload on the way to the place was taken out of. */
function wholes(place: Place): readonly Place[] {
  return place.proj.flatMap(({ kind }, i) => (kind === "some" || kind === "variant" || kind === "variantField" ? [{ ...place, proj: place.proj.slice(0, i) }] : []));
}
