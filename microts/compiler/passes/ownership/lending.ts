/**
 * The references of one body at one moment: what each borrows, and the statements at which
 * it is in use.
 */

import type { MirLocalId } from "../../support/ids.ts";
import { liveLocals, type LocalLiveness, withSources } from "../../mir/dataflow-live.ts";
import type { MirBlock, MirStmt } from "../../mir/nodes.ts";
import { bindsOf, forEachNestedBlock, forEachStmt, lateBindingOf } from "../../mir/visit.ts";
import type { Access } from "./access.ts";
import type { Aliases, Storage } from "./alias.ts";
import { type Body, isDowncast, localPlace, type OwnershipContext } from "./context.ts";
import type { Layout } from "./layout.ts";

/** A reference in use over a stretch of the program. */
export interface Loan {
  readonly local: MirLocalId;
  readonly storage: Storage;
  readonly exclusive: boolean;
}

export class Lending {
  /** One for each place the reference can name. */
  private readonly loans = new Map<MirLocalId, Loan[]>();
  /** The items of the loops and sorts around each statement that borrow their array. */
  private readonly inside = new Map<MirStmt, readonly MirLocalId[]>();
  /**
   * The references that are bound several times and have one region for all of it: another
   * reference, derived from them, is in use across a later binding. What they named before
   * stays borrowed as long as they are in use.
   */
  private readonly keptGoing = new Set<MirLocalId>();
  /** For the locals with a loan. */
  private readonly live: LocalLiveness;
  private allLive: LocalLiveness | null = null;
  private readonly inUse = new Map<MirStmt, ReadonlySet<MirLocalId>>();
  private readonly loansInUse = new Map<MirStmt, readonly Loan[]>();
  private ranges: ReadonlyMap<MirLocalId, readonly MirStmt[]> | null = null;

  constructor(
    private readonly cx: OwnershipContext,
    private readonly body: Body,
    private readonly aliases: Aliases,
    private readonly accessesOf: (stmt: MirStmt) => readonly Access[],
  ) {
    const { fn, block } = body;
    const iterated = new Map<MirStmt, MirLocalId>();
    for (const local of aliases.locals()) for (const storage of aliases.all(localPlace(fn, local))) this.lend(local, storage, fn.locals.get(local).binding === "mut");
    forEachStmt(block, (stmt) => {
      if (stmt.kind === "sortBy") {
        iterated.set(stmt, stmt.a);
        // The array is lent for the whole sort, and its elements to the body.
        for (const local of [stmt.a, stmt.b]) {
          const storages = aliases.all(localPlace(fn, local));
          this.loans.set(local, storages.map((storage) => ({ local, storage, exclusive: true })));
        }
      }
      if (stmt.kind === "match" && this.opensForWriting(stmt)) for (const { local } of bindsOf(stmt)) this.loans.set(local, (this.loans.get(local) ?? []).map((loan) => ({ ...loan, exclusive: true })));
      if (stmt.kind !== "forEach" || stmt.source.kind === "const" || this.givesElements(stmt)) return;
      iterated.set(stmt, stmt.item);
      if (!this.loans.has(stmt.item)) for (const storage of aliases.at(stmt.source.place, stmt)) this.lend(stmt.item, storage, false);
    });
    this.enclose(block, [], iterated);
    this.live = liveLocals(fn, block, { iterates: (loop) => iterated.get(loop) ?? null, tracks: (local) => this.loans.has(local), work: cx.work });
    forEachStmt(block, (stmt) => {
      const bound = lateBindingOf(stmt);
      if (bound === null || this.keptGoing.has(bound.local)) return;
      const isDerived = (local: MirLocalId) => local !== bound.local && (this.loans.get(local) ?? []).some(({ storage }) => storage.via.includes(bound.local));
      const across = this.live.within(stmt);
      cx.work.count(1);
      if ([...across].some(isDerived)) this.keptGoing.add(bound.local);
    });
  }

  private enclose(block: MirBlock, items: readonly MirLocalId[], iterated: ReadonlyMap<MirStmt, MirLocalId>): void {
    for (const stmt of block.stmts) {
      this.inside.set(stmt, items);
      const item = iterated.get(stmt);
      forEachNestedBlock(stmt, (nested) => this.enclose(nested, item === undefined ? items : [...items, item], iterated));
    }
  }

  /**
   * The match looks at something inside a payload, and an arm writes to it. The payload is
   * opened before the match, for all its arms: what any of them binds is part of something
   * that is lent for writing.
   */
  private opensForWriting(stmt: Extract<MirStmt, { readonly kind: "match" }>): boolean {
    return stmt.scrutinee.proj.some(isDowncast) && bindsOf(stmt).some(({ local }) => this.body.fn.locals.get(local).binding === "mut");
  }

  /** The loop owns the array and gives its elements to the body. */
  private givesElements({ item }: Extract<MirStmt, { readonly kind: "forEach" }>): boolean {
    const { binding, ty } = this.body.fn.locals.get(item);
    return binding === "value" && !this.cx.copyable(ty);
  }

  private lend(local: MirLocalId, storage: Storage, exclusive: boolean): void {
    const loan = { local, storage, exclusive };
    const known = this.loans.get(local);
    if (known === undefined) this.loans.set(local, [loan]);
    else known.push(loan);
  }

  /** The loans in use after the statement has its operands. Those the statement makes for what follows it are among them. */
  at(stmt: MirStmt): readonly Loan[] {
    let found = this.loansInUse.get(stmt);
    if (found === undefined) this.loansInUse.set(stmt, (found = this.of(this.inUseAt(stmt), stmt)));
    return found;
  }

  isInUse(local: MirLocalId, stmt: MirStmt): boolean {
    return this.inUseAt(stmt).has(local);
  }

  /** The loans in use at the start of a block of the statement. */
  atEntry(block: MirBlock, stmt: MirStmt): readonly Loan[] {
    return this.of(this.withSourcesAt(this.live.entry(block), stmt), stmt);
  }

  /** The loans of the loops and sorts around the statement. */
  around(stmt: MirStmt): readonly Loan[] {
    return this.of(this.inside.get(stmt) ?? [], stmt);
  }

  /** The references the accesses go through. */
  through(accesses: readonly Access[], stmt: MirStmt): readonly Loan[] {
    return this.of(new Set(accesses.flatMap(({ storage }) => storage.via)), stmt);
  }

  /** The loans of the references that can be in use at the statement. */
  private of(live: Iterable<MirLocalId>, stmt: MirStmt): readonly Loan[] {
    return [...live].flatMap((local) => this.loans.get(local) ?? []).filter(({ local, storage }) => this.keptGoing.has(local) || this.aliases.reaches(storage, stmt));
  }

  private inUseAt(stmt: MirStmt): ReadonlySet<MirLocalId> {
    let found = this.inUse.get(stmt);
    if (found === undefined) {
      this.inUse.set(stmt, (found = this.withSourcesAt(this.live.within(stmt), stmt)));
      this.cx.work.count(found.size);
    }
    return found;
  }

  /** The region of a reference lasts as long as that of each one derived from it. */
  private withSourcesAt(live: Iterable<MirLocalId>, stmt: MirStmt): ReadonlySet<MirLocalId> {
    return withSources(live, (local) => this.of([local], stmt).flatMap(({ storage }) => storage.via));
  }

  /** The statements at which nothing may write what the local names, or for a value the place it was read from. */
  statementsOf(local: MirLocalId, layout: Layout): readonly MirStmt[] {
    if (this.loans.has(local)) return (this.ranges ??= this.findRanges(layout)).get(local) ?? [];
    this.allLive ??= liveLocals(this.body.fn, this.body.block, { work: this.cx.work });
    const live = this.allLive;
    return layout.span(local).filter((stmt) => live.within(stmt).has(local));
  }

  private findRanges(layout: Layout): ReadonlyMap<MirLocalId, readonly MirStmt[]> {
    const ranges = new Map<MirLocalId, MirStmt[]>();
    for (const stmt of layout.statements) {
      const held = this.accessesOf(stmt).flatMap((access) => (access.held ? access.storage.via : []));
      // The body of a loop does not write the array, also on a path that leaves the loop.
      const iterated = this.around(stmt).flatMap(({ storage }) => storage.via);
      for (const local of new Set([...this.inUseAt(stmt), ...held, ...iterated])) {
        const range = ranges.get(local);
        if (range === undefined) ranges.set(local, [stmt]);
        else range.push(stmt);
      }
    }
    return ranges;
  }
}
