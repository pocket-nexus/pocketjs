/**
 * What holds in one body at one moment: the references that are live at each statement,
 * the accesses that conflict with them under the rules of Rust, and whether a place can
 * give its value away. A rewrite of the body ends the validity of all of it.
 */

import { unreachable } from "../../support/assert.ts";
import type { FnId, MirLocalId } from "../../support/ids.ts";
import { PlaceLiveness, type QueryWithout } from "../../mir/dataflow-live.ts";
import type { MatchArm, MatchBind, MirBlock, MirStmt, Place } from "../../mir/nodes.ts";
import type { PassedOn } from "../../mir/part-uses.ts";
import { placesOverlap } from "../../mir/place.ts";
import { type Access, accessesOf, calleeOf, handedCaps, storageModel } from "./access.ts";
import { Aliases, type PartOf, type Storage } from "./alias.ts";
import { type Body, capMode, isDowncast, type OwnershipContext, rootLocal } from "./context.ts";
import type { CallEffects, StateEffect } from "./effects.ts";
import { Layout } from "./layout.ts";
import { Lending, type Loan } from "./lending.ts";
import { NearAccesses } from "./near.ts";
import { Numbering } from "./numbering.ts";
import { borrowedPart, downcastOf, isPartOf } from "./place-parts.ts";

export interface Conflict {
  readonly stmt: MirStmt;
  readonly loan: Loan;
  /** The conflict is the making of a reference, and not a use of the place. */
  readonly creates: boolean;
  /** The accesses the loan is in the way of. Empty for a capability the statement hands over. */
  readonly against: readonly Access[];
}

export interface Located {
  readonly stmt: MirStmt;
  readonly access: Access;
}

export type Giving = { readonly how: "move" | "take"; readonly place: Place };

interface WayOut {
  readonly how: Giving["how"];
  /** The storage the value leaves, and the place the statement names it with. */
  readonly given: Storage & { readonly written: Place };
}

/** The references an access goes through that are in use until the statement ends. */
interface Ending {
  /** The position of the operand the access comes from. */
  readonly operand: number | null;
  readonly loans: readonly Loan[];
}

/** The moment the value leaves: once the statement has its operands, or at the start of a block. */
export type Moment = { readonly kind: "after"; readonly stmt: MirStmt } | { readonly kind: "entry"; readonly stmt: Extract<MirStmt, { readonly kind: "match" }>; readonly block: MirBlock };

export class Flow {
  readonly aliases: Aliases;
  private readonly accessed = new Map<MirStmt, NearAccesses>();
  private readonly given = new Map<MirStmt, Map<number, Giving | null>>();
  private readonly ending = new Map<MirStmt, readonly Ending[]>();
  private readonly borrowed = new Map<Place, Place>();
  private places: Layout | null = null;
  private references: Lending | null = null;
  private liveness: PlaceLiveness | null = null;
  private livenessOfOwners: PlaceLiveness | null = null;
  private ruledOut: ReadonlySet<MirBlock> | null = null;
  private reading: ReadonlyMap<MirLocalId, readonly { readonly storage: Storage; readonly isInside: boolean }[]> | null = null;
  private located: ReadonlyMap<MirLocalId, readonly Located[]> | null = null;

  /** What needs the whole body is computed when it is asked for. */
  constructor(
    private readonly cx: OwnershipContext,
    readonly body: Body,
    private readonly effects: CallEffects,
    parts: readonly PartOf[] = [],
  ) {
    this.aliases = new Aliases(cx, body, parts);
  }

  get layout(): Layout {
    if (this.places === null) {
      this.places = new Layout(this.body.fn, this.body.block);
      this.cx.work.count(this.places.statements.length);
    }
    return this.places;
  }

  private get lending(): Lending {
    return (this.references ??= new Lending(this.cx, this.body, this.aliases, (stmt) => this.accesses(stmt)));
  }

  /** The reference, or one derived from it, is used after the statement has its operands. */
  isInUse(local: MirLocalId, stmt: MirStmt): boolean {
    return this.lending.isInUse(local, stmt);
  }

  /** What a function does to the application state. */
  stateOf(fn: FnId): StateEffect {
    return this.effects.of(fn);
  }

  /** A call of the function changes the place, which is in the state of the application. */
  writesState(fn: FnId, place: Place): boolean {
    return this.effects.writesState(fn, place);
  }

  /** What a function does to a place that may share storage with the one it is lent. Null: it does not use it. */
  lentTo(lent: PassedOn, place: Place): "writes" | "reads" | null {
    return this.effects.writesLent(lent, place) ? "writes" : this.effects.usesLent(lent, place) ? "reads" : null;
  }

  /** The places may share storage. */
  overlap(a: Storage, b: Storage): boolean {
    const met = this.aliases.meet(a, b);
    return met !== null && placesOverlap(...met);
  }

  /** References to the places borrow parts that Rust does not tell apart: see `borrowedPart`. */
  clash(a: Storage, b: Storage): boolean {
    const met = this.aliases.meet(a, b);
    return met !== null && placesOverlap(this.borrowedPart(met[0]), this.borrowedPart(met[1]));
  }

  private borrowedPart(place: Place): Place {
    let part = this.borrowed.get(place);
    if (part === undefined) this.borrowed.set(place, (part = borrowedPart(this.cx, this.body, place)));
    return part;
  }

  accesses(stmt: MirStmt): readonly Access[] {
    return this.accessesAt(stmt).all;
  }

  /** The accesses of the statement that can share storage with the place, and some that do not. */
  accessesNear(stmt: MirStmt, storage: Storage): readonly Access[] {
    const near = this.accessesAt(stmt).near(storage);
    this.cx.work.count(near.length);
    return near;
  }

  private accessesAt(stmt: MirStmt): NearAccesses {
    let accesses = this.accessed.get(stmt);
    if (accesses === undefined) {
      const all = accessesOf(this.cx, this.body, this.aliases, stmt);
      this.accessed.set(stmt, (accesses = new NearAccesses(all, (place) => this.borrowedPart(place))));
      this.cx.work.count(1 + all.length);
    }
    return accesses;
  }

  /** What the body does to the storage of a local after the statement with the number, in the order of the statements. */
  *accessesOfLocal(local: MirLocalId, after = -1): IterableIterator<Located> {
    this.located ??= this.locate();
    const all = this.located.get(local) ?? [];
    let [low, high] = [0, all.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      const at = all[middle];
      if (at !== undefined && (this.layout.of(at.stmt)?.first ?? 0) <= after) low = middle + 1;
      else high = middle;
    }
    for (let i = low; i < all.length; i++) {
      const located = all[i];
      this.cx.work.count(1);
      if (located !== undefined) yield located;
    }
  }

  private locate(): ReadonlyMap<MirLocalId, readonly Located[]> {
    const located = new Map<MirLocalId, Located[]>();
    for (const stmt of this.layout.statements) {
      for (const access of this.accesses(stmt)) {
        const root = rootLocal(access.storage.place);
        if (root === null) continue;
        const known = located.get(root);
        if (known === undefined) located.set(root, [{ stmt, access }]);
        else known.push({ stmt, access });
      }
    }
    return located;
  }

  /** Every pair of a live reference and an access Rust does not allow while it is live. */
  conflicts(): readonly Conflict[] {
    const found: Conflict[] = [];
    for (const stmt of this.layout.statements) for (const conflict of this.conflictsAt(stmt)) found.push(conflict);
    return found;
  }

  private conflictsAt(stmt: MirStmt): readonly Conflict[] {
    const accesses = this.accesses(stmt);
    const loans = this.lending.at(stmt);
    const inUse = new Set(loans);
    const caps = handedCaps(this.cx.program, stmt);
    const isHanded = ({ storage: { place: { base } }, exclusive }: Loan) => caps.some(({ cap, mode }) => base.kind === "cap" && base.cap === cap && (exclusive || mode === "exclusive"));
    const meeting = (loan: Loan) => this.accessesNear(stmt, loan.storage).filter((access) => this.meets(access, loan));
    const through = (among: readonly Access[]) => this.lending.through(among, stmt).filter((loan) => !inUse.has(loan));

    // A reference the statement uses last is live while the other operands are read, and one it lends or stores through while the callee runs.
    const stores = accesses.filter(({ effect, held }) => effect === "write" || held);
    const certain = new Map<Loan, readonly Access[]>();
    for (const loan of through(accesses)) {
      const reads = meeting(loan).filter(({ effect }) => effect !== "write");
      if (reads.length > 0) certain.set(loan, reads);
    }
    for (const loan of [...loans, ...through(stores)]) if (isHanded(loan) && !certain.has(loan)) certain.set(loan, []);
    const met = loans.flatMap((loan): Conflict[] => {
      const against = certain.has(loan) ? [] : meeting(loan);
      return against.length === 0 ? [] : [{ stmt, loan, creates: against.every(({ creates }) => creates.length > 0), against }];
    });
    return [...[...certain].map(([loan, against]): Conflict => ({ stmt, loan, creates: false, against })), ...met];
  }

  private meets({ storage, exclusive, creates }: Access, loan: Loan): boolean {
    if (!exclusive && !loan.exclusive) return false;
    if (creates.includes(loan.local) || storage.via.includes(loan.local)) return false;
    return this.clash(storage, loan.storage);
  }

  /**
   * The reference stands for the value the place had when it was made: while it is live,
   * nothing writes a part that is read through it. A write beside these parts shows in none of
   * its uses, also when Rust does not tell the two apart. Then the uses name the place itself,
   * and find what they would have found in a copy. Neither does a write by a statement that
   * uses the reference last and has read the value before it writes.
   */
  isStable(local: MirLocalId): boolean {
    const range = this.lending.statementsOf(local, this.layout).filter((stmt) => this.isInUse(local, stmt) || this.isHeldThrough(local, stmt));
    this.cx.work.count(range.length);
    return this.aliases.allOf(local).every((named) => {
      const writing = range.filter((stmt) => this.writes(stmt, named));
      if (writing.length === 0) return true;
      const reads = this.readsThrough(local);
      this.cx.work.count(writing.length * reads.length);
      return !writing.some((stmt) => reads.some(({ storage, isInside }) => this.writes(stmt, storage, isInside)));
    });
  }

  /** A callee reads through the reference while it runs. One that is lent a value sees what the value was when the call began: calls.ts sees to that. */
  private isHeldThrough(local: MirLocalId, stmt: MirStmt): boolean {
    return this.accesses(stmt).some(({ storage, held, lentTo }) => {
      if (!held || !storage.via.includes(local)) return false;
      const param = lentTo === null ? undefined : this.cx.program.fns.get(lentTo.callee).params[lentTo.param];
      return lentTo === null || param === undefined || !this.cx.isLentValue(lentTo.callee, param);
    });
  }

  /** What is read through a reference. `isInside`: the statement finds a place inside the storage, and reads nothing of what is there. */
  private readsThrough(local: MirLocalId): readonly { readonly storage: Storage; readonly isInside: boolean }[] {
    this.reading ??= this.findReads();
    return this.reading.get(local) ?? [];
  }

  private findReads(): ReadonlyMap<MirLocalId, readonly { readonly storage: Storage; readonly isInside: boolean }[]> {
    const reads = new Map<MirLocalId, { readonly storage: Storage; readonly isInside: boolean }[]>();
    for (const stmt of this.layout.statements) {
      for (const { storage, effect, creates } of this.accesses(stmt)) {
        // A reference reads at its own uses. A loop over references takes the length of the array, and a pattern looks at the variant.
        const isInside = effect === "length" || (creates.length > 0 && stmt.kind !== "match" && stmt.kind !== "unwrap");
        for (const local of storage.via) {
          const known = reads.get(local);
          if (known === undefined) reads.set(local, [{ storage, isInside }]);
          else known.push({ storage, isInside });
        }
      }
    }
    return reads;
  }

  /** Nothing writes the place while the local is live. */
  keeps(named: Storage, local: MirLocalId): boolean {
    const range = this.lending.statementsOf(local, this.layout);
    this.cx.work.count(range.length);
    return !range.some((stmt) => this.writes(stmt, named));
  }

  /** The statement writes the place, or calls a function that does. `isLength`: it changes the length of the array at the place. Its blocks do not count. */
  mayWrite(stmt: MirStmt, named: Storage, isLength: boolean): boolean {
    return this.writes(stmt, named, isLength);
  }

  /** With `isOfPosition` only what is around the place or the whole of it counts, which decides whether the place is there and how long it is. */
  private writes(stmt: MirStmt, named: Storage, isOfPosition = false): boolean {
    const callee = calleeOf(stmt);
    if (callee !== null && this.effects.writesState(callee, named.place)) return true;
    return this.accessesNear(stmt, named).some(({ storage, effect, creates, held: lent, lentTo }) => {
      if (effect === "update" && lentTo !== null) {
        const met = this.aliases.meet(storage, named);
        return met !== null && this.effects.writesLent({ place: met[0], callee: lentTo.callee, param: lentTo.param }, met[1]);
      }
      // A reference for a call is written by it, one that is bound by its own uses.
      const writes = effect === "write" || (effect === "update" && (lent || creates.length === 0));
      if (!writes) return false;
      const met = this.aliases.meet(storage, named);
      return met !== null && placesOverlap(...met) && (!isOfPosition || met[0].proj.length <= met[1].proj.length);
    });
  }

  /**
   * How the value at the place can leave it at that moment; null when it is read again,
   * is borrowed, or is in storage that has to keep a value. The uses of the reference
   * local `ignore` do not count: they would be uses of the new owner. `index` is the
   * position of the operand among those of the statement.
   */
  give(place: Place, moment: Moment, { ignore = null, index = 0 }: { readonly ignore?: MirLocalId | null; readonly index?: number } = {}): Giving | null {
    if (moment.kind === "entry" || ignore !== null) return this.findWay(place, moment, ignore, index);
    let known = this.given.get(moment.stmt);
    if (known === undefined) this.given.set(moment.stmt, (known = new Map()));
    let giving = known.get(index);
    if (giving === undefined) known.set(index, (giving = this.findWay(place, moment, null, index)));
    return giving;
  }

  private findWay(place: Place, moment: Moment, ignore: MirLocalId | null, index: number): Giving | null {
    const way = this.waysOut(place, moment, ignore, index).find(({ given }) => this.keeping(moment, given, ignore, index).length === 0);
    return way === undefined ? null : { how: way.how, place: way.given.written };
  }

  /** The references that alone keep the value from leaving its place. Empty when it can leave, and when it could not without them. */
  keepers(place: Place, stmt: MirStmt, index: number): readonly Loan[] {
    const moment: Moment = { kind: "after", stmt };
    const [first, ...others] = this.waysOut(place, moment, null, index).map(({ given }) => this.keeping(moment, given, null, index));
    return first === undefined || others.some((keeping) => keeping.length === 0) ? [] : first;
  }

  /** The value is in a local that could give it away, if later statements did not read it. */
  waitsForReads(place: Place, stmt: MirStmt, index: number): boolean {
    const given = this.aliases.resolve(place);
    const { base, proj } = given.place;
    const isOwn = base.kind === "local" && this.body.fn.locals.get(base.local).binding === "value" && !proj.some((step) => step.kind === "index" || isDowncast(step));
    if (!isOwn || !this.placeLiveness.afterValue(stmt, given.place) || this.isNeededBeside(stmt, given, index)) return false;
    return this.keeping({ kind: "after", stmt }, { place: given.place, via: [], below: [], bound: [] }, null, index).length === 0;
  }

  /** How the value could leave a place no reference borrows, the best way first. */
  private waysOut(place: Place, moment: Moment, ignore: MirLocalId | null, index: number): readonly WayOut[] {
    const { stmt } = moment;
    const written = this.aliases.resolve(place);
    const { place: stored, via } = written;
    // What a reference names on one path or another stays there.
    if (stored.base.kind === "local" && this.aliases.isBoundLater(stored.base.local)) return [];
    const tagged = downcastOf(stored);
    const liveness = ignore === null ? this.placeLiveness : this.ownerLiveness;
    const without = ignore === null ? [] : [ignore];
    const isDead = (part: Place) => !(moment.kind === "after" ? liveness.afterValue(stmt, part, without) : liveness.entry(moment.block, part, without));
    if (!isDead(stored) || this.isNeededBeside(stmt, written, index)) return [];

    const { locals } = this.body.fn;
    const { base } = stored;
    const isOwn = base.kind === "local" && locals.get(base.local).binding === "value";
    const direct = { written: stored, place: stored, via: [], below: [], bound: [] };
    const ways: WayOut[] = [];
    // A value without one of its parts has no variant any more: the whole is not used again, and no part is stored
    // back. The fields an arm binds come out of the variant together.
    const keepsTag = tagged !== null && (moment.kind === "after" ? !isDead(tagged) : this.armsOpening(moment).some(({ body, binds }) => liveness.entry(body, tagged, localsOf(binds))));
    if (isOwn && !stored.proj.some(({ kind }) => kind === "index") && !keepsTag) ways.push({ how: "move", given: direct });
    if (!this.cx.defaultable(stored.ty) || !(isOwn || this.isExclusive(stored))) return ways;
    // A reference that is exclusive anyway reaches the place without a second name for it.
    if (via.every((local) => local !== ignore && locals.get(local).binding === "mut")) ways.push({ how: "take", given: { ...written, written: place } });
    if (!this.aliases.hasPosition(stored)) ways.push({ how: "take", given: direct });
    return ways;
  }

  /**
   * The arms at the start of which the variant a payload leaves is open. What the match looks
   * at can be inside that variant: then it is opened before the match, for every arm.
   */
  private armsOpening({ stmt, block }: Extract<Moment, { readonly kind: "entry" }>): readonly MatchArm[] {
    return downcastOf(this.aliases.resolve(stmt.scrutinee).place) === null ? stmt.arms.filter(({ body }) => body === block) : stmt.arms;
  }

  private isExclusive({ base }: Place): boolean {
    const { fn } = this.body;
    switch (base.kind) {
      case "local":
        return fn.locals.get(base.local).binding === "mut";
      case "cap":
        return capMode(fn, base.cap) === "exclusive";
      case "static":
      case "cell":
        return false;
      default:
        return unreachable(base, "place base");
    }
  }

  /**
   * Another operand of the statement, or the function it calls, needs what the place holds.
   * A bitwise copy does not: modes.ts reads it before the value leaves. Of several operands
   * that take the value, or parts of it, the one for the largest part gets it, and among
   * equals the last. The others are copied before the statement. An operand that is copied
   * itself, because the value it is for stays in use, leaves the value to the next smaller one.
   */
  private isNeededBeside(stmt: MirStmt, given: Storage, index: number): boolean {
    const callee = calleeOf(stmt);
    if (callee !== null && this.effects.of(callee).reads.some((read) => placesOverlap(read, given.place))) return true;
    return this.accessesNear(stmt, given).some(({ storage, effect, creates, use }) => {
      if (effect === "write" || creates.length > 0 || use?.index === index || use?.role === "copy" || !this.overlap(storage, given)) return false;
      if (use?.role !== "consume") return true;
      if (isPartOf(given.place, storage.place)) return use.operand.kind !== "const" && this.give(use.operand.place, { kind: "after", stmt }, { index: use.index }) !== null;
      return !isPartOf(storage.place, given.place) && use.index > index;
    });
  }

  /**
   * The live references that borrow the place, other than the ones it is reached through.
   * Values leave their places after the statement has read its copies: see modes.ts. What
   * it lends or reaches through an exclusive reference comes later. The operand with the
   * position `index` is the value itself: it names `given` from then on.
   */
  private keeping(moment: Moment, given: Storage, ignore: MirLocalId | null, index: number): readonly Loan[] {
    const { stmt } = moment;
    const live = moment.kind === "after" ? this.lending.at(stmt) : this.lending.atEntry(moment.block, stmt);
    const loans = [...live, ...this.endingAt(stmt).flatMap(({ operand, loans }) => (operand === index ? [] : loans)), ...this.lending.around(stmt)];
    this.cx.work.count(loans.length);
    return loans.filter(({ local, storage }) => {
      // What was derived from the new owner refers to it afterwards.
      const derived = ignore !== null && storage.via.includes(ignore);
      return !derived && !given.via.includes(local) && this.clash(storage, given);
    });
  }

  private endingAt(stmt: MirStmt): readonly Ending[] {
    let ending = this.ending.get(stmt);
    if (ending === undefined) {
      const isShared = (local: MirLocalId) => this.body.fn.locals.get(local).binding === "ref";
      const late = this.accesses(stmt).filter(({ held, storage: { via } }) => held || !via.every(isShared));
      ending = late.map((access) => ({ operand: access.use?.index ?? null, loans: this.lending.through([access], stmt) }));
      this.ending.set(stmt, ending);
    }
    return ending;
  }

  /** One solution answers for every place a statement reads. */
  private get placeLiveness(): PlaceLiveness {
    return (this.liveness ??= this.newLiveness(this.givers(), []));
  }

  /** One solution answers for every reference that could become the owner of what it names. */
  private get ownerLiveness(): PlaceLiveness {
    return (this.livenessOfOwners ??= this.newLiveness([], this.owners()));
  }

  /** Every place a statement reads or lends to a call, with what its downcasts are applied to: what `give` can be asked about. */
  private givers(): readonly Place[] {
    const places: Place[] = [];
    for (const stmt of this.layout.statements) {
      for (const { storage, effect, lentTo } of this.accesses(stmt)) {
        if ((effect !== "read" && lentTo === null) || this.cx.copyable(storage.place.ty)) continue;
        places.push(storage.place);
        const tagged = downcastOf(storage.place);
        if (tagged !== null) places.push(tagged);
      }
    }
    return places;
  }

  /** What each reference, item of a loop and bind of an arm takes its value from. */
  private owners(): readonly QueryWithout[] {
    const queries: QueryWithout[] = [];
    const add = (place: Place, ...without: readonly MirLocalId[]) => {
      const { place: stored } = this.aliases.resolve(place);
      queries.push({ place: stored, without });
      const tagged = downcastOf(stored);
      if (tagged !== null) queries.push({ place: tagged, without });
    };
    for (const stmt of this.layout.statements) {
      if (stmt.kind === "let" && stmt.value?.kind === "ref") add(stmt.value.place, stmt.local);
      if (stmt.kind === "forEach" && stmt.source.kind !== "const") add(stmt.source.place, stmt.item);
      if (stmt.kind !== "match") continue;
      for (const { binds } of stmt.arms) {
        for (const { local } of binds) if (this.aliases.isAlias(local)) for (const place of [this.aliases.declared(local), stmt.scrutinee]) add(place, local);
        add(stmt.scrutinee, ...localsOf(binds));
      }
    }
    return queries;
  }

  /** The blocks no execution starts: see numbering.ts. */
  private get unreached(): ReadonlySet<MirBlock> {
    return (this.ruledOut ??= new Numbering(this.cx, this).unreached);
  }

  /** The references to the elements loops go over. */
  private get items(): ReadonlySet<MirLocalId> {
    const { locals } = this.body.fn;
    return new Set(this.layout.statements.flatMap((stmt) => (stmt.kind === "forEach" && locals.get(stmt.item).binding !== "value" ? [stmt.item] : [])));
  }

  private newLiveness(queries: readonly Place[], without: readonly QueryWithout[]): PlaceLiveness {
    const { cx, body, effects } = this;
    const model = storageModel(body, effects, (stmt) => this.accesses(stmt));
    return new PlaceLiveness(body.fn, body.block, model, queries, without, cx.work, { unreached: this.unreached, items: this.items });
  }
}

function localsOf(binds: readonly MatchBind[]): readonly MirLocalId[] {
  return binds.map(({ local }) => local);
}
