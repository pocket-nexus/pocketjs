/**
 * What holds in one body at one moment: the references that are live at each statement,
 * the accesses that conflict with them under the rules of Rust, and whether a place can
 * give its value away. A rewrite of the body ends the validity of all of it.
 */

import { unreachable } from "../../support/assert.ts";
import type { FnId, MirLocalId } from "../../support/ids.ts";
import { forgetIndices, samePlace } from "../../mir/dataflow-places.ts";
import { type LocalLiveness, PlaceLiveness, liveLocals } from "../../mir/dataflow-live.ts";
import type { MirBlock, MirStmt, Place } from "../../mir/nodes.ts";
import { placesOverlap, placeType } from "../../mir/place.ts";
import { forEachNestedBlock, forEachStmt } from "../../mir/visit.ts";
import { type Access, accessesOf, calleeOf, handedCaps, storageModel } from "./access.ts";
import { Aliases, type PartOf, type Storage } from "./alias.ts";
import { type Body, capMode, isDowncast, type OwnershipContext } from "./context.ts";
import type { CallEffects } from "./effects.ts";

/** A reference in use over a stretch of the program. */
export interface Loan {
  readonly local: MirLocalId;
  readonly storage: Storage;
  readonly exclusive: boolean;
}

export interface Conflict {
  readonly stmt: MirStmt;
  readonly loan: Loan;
  /** The conflict is the making of a reference, and not a use of the place. */
  readonly creates: boolean;
}

export type Giving = { readonly how: "move" | "take"; readonly place: Place };

interface WayOut {
  readonly how: Giving["how"];
  /** The storage the value leaves, and the place the statement names it with. */
  readonly given: Storage & { readonly written: Place };
}

/** The moment the value leaves: once the statement has its operands, or at the start of a block. */
export type Moment = { readonly kind: "after"; readonly stmt: MirStmt } | { readonly kind: "entry"; readonly stmt: MirStmt; readonly block: MirBlock };

export class Flow {
  readonly aliases: Aliases;
  private readonly live: LocalLiveness;
  private readonly loans = new Map<MirLocalId, Loan>();
  private readonly accessed = new Map<MirStmt, readonly Access[]>();
  /** The items of the loops and sorts around each statement that borrow their array. */
  private readonly inside = new Map<MirStmt, readonly MirLocalId[]>();
  private liveness: PlaceLiveness | null = null;

  constructor(
    private readonly cx: OwnershipContext,
    readonly body: Body,
    private readonly effects: CallEffects,
    parts: readonly PartOf[] = [],
  ) {
    const { fn, block } = body;
    this.aliases = new Aliases(cx, body, parts);
    const iterated = new Map<MirStmt, MirLocalId>();
    for (const local of this.aliases.locals()) this.lend(local, this.aliases.of(local), fn.locals.get(local).binding === "mut");
    forEachStmt(block, (stmt) => {
      if (stmt.kind === "sortBy") {
        iterated.set(stmt, stmt.a);
        // The array is lent for the whole sort, and its elements to the body.
        for (const local of [stmt.a, stmt.b]) this.lend(local, this.aliases.of(local), true);
      }
      if (stmt.kind !== "forEach" || stmt.source.kind === "const" || this.givesElements(stmt)) return;
      iterated.set(stmt, stmt.item);
      if (!this.loans.has(stmt.item)) this.lend(stmt.item, this.aliases.resolve(stmt.source.place), false);
    });
    this.enclose(block, [], iterated);
    // The region of a reference lasts as long as that of each one derived from it.
    const needs = (local: MirLocalId) => this.loans.get(local)?.storage.via ?? [];
    this.live = liveLocals(fn, block, { needs, iterates: (loop) => iterated.get(loop) ?? null });
  }

  private enclose(block: MirBlock, items: readonly MirLocalId[], iterated: ReadonlyMap<MirStmt, MirLocalId>): void {
    for (const stmt of block.stmts) {
      this.inside.set(stmt, items);
      const item = iterated.get(stmt);
      forEachNestedBlock(stmt, (nested) => this.enclose(nested, item === undefined ? items : [...items, item], iterated));
    }
  }

  /** The loop owns the array and gives its elements to the body. */
  private givesElements({ item }: Extract<MirStmt, { readonly kind: "forEach" }>): boolean {
    const { binding, ty } = this.body.fn.locals.get(item);
    return binding === "value" && !this.cx.copyable(ty);
  }

  private lend(local: MirLocalId, storage: Storage, exclusive: boolean): void {
    this.loans.set(local, { local, storage, exclusive });
  }

  /** What a function reads and writes of the application state. */
  stateOf(fn: FnId): readonly Place[] {
    const { reads, writes } = this.effects.of(fn);
    return [...reads, ...writes];
  }

  /** The places may share storage. */
  overlap(a: Storage, b: Storage): boolean {
    const met = this.aliases.meet(a, b);
    return met !== null && placesOverlap(...met);
  }

  /** References to the places borrow parts that Rust does not tell apart: see `borrowedPart`. */
  clash(a: Storage, b: Storage): boolean {
    const met = this.aliases.meet(a, b);
    return met !== null && placesOverlap(borrowedPart(this.cx, this.body, met[0]), borrowedPart(this.cx, this.body, met[1]));
  }

  accesses(stmt: MirStmt): readonly Access[] {
    let accesses = this.accessed.get(stmt);
    if (accesses === undefined) this.accessed.set(stmt, (accesses = accessesOf(this.cx, this.body, this.aliases, stmt)));
    return accesses;
  }

  /** The loans in use after the statement has its operands. Those the statement makes for what follows it are among them. */
  loansAt(stmt: MirStmt): readonly Loan[] {
    return this.loansIn(this.live.within(stmt));
  }

  /** The references the accesses go through. */
  private loansThrough(accesses: readonly Access[]): readonly Loan[] {
    return this.loansIn(new Set(accesses.flatMap(({ storage }) => storage.via)));
  }

  private loansIn(live: Iterable<MirLocalId>): readonly Loan[] {
    return [...live].flatMap((local) => this.loans.get(local) ?? []);
  }

  isLiveAt(stmt: MirStmt, local: MirLocalId): boolean {
    return this.live.within(stmt).has(local);
  }

  /** Every pair of a live reference and an access Rust does not allow while it is live. */
  conflicts(): readonly Conflict[] {
    const found: Conflict[] = [];
    forEachStmt(this.body.block, (stmt) => void found.push(...this.conflictsAt(stmt)));
    return found;
  }

  private conflictsAt(stmt: MirStmt): readonly Conflict[] {
    const accesses = this.accesses(stmt);
    const loans = this.loansAt(stmt);
    const caps = handedCaps(this.cx.program, stmt);
    const isHanded = ({ storage: { place: { base } }, exclusive }: Loan) => caps.some(({ cap, mode }) => base.kind === "cap" && base.cap === cap && (exclusive || mode === "exclusive"));
    const meeting = (loan: Loan, among: readonly Access[]) => among.filter((access) => this.meets(access, loan));
    const through = (among: readonly Access[]) => this.loansThrough(among).filter((loan) => !loans.includes(loan));

    // A reference the statement uses last is live while the other operands are read, and one it lends or stores through while the callee runs.
    const stores = accesses.filter(({ effect, held }) => effect === "write" || held);
    const reads = accesses.filter(({ effect }) => effect !== "write");
    const ended = through(accesses).filter((loan) => meeting(loan, reads).length > 0);
    const kept = [...loans, ...through(stores)].filter(isHanded);
    const certain = new Set([...ended, ...kept]);
    const met = loans.flatMap((loan): Conflict[] => {
      const against = certain.has(loan) ? [] : meeting(loan, accesses);
      return against.length === 0 ? [] : [{ stmt, loan, creates: against.every(({ creates }) => creates.length > 0) }];
    });
    return [...[...certain].map((loan): Conflict => ({ stmt, loan, creates: false })), ...met];
  }

  private meets({ storage, exclusive, creates }: Access, loan: Loan): boolean {
    if (!exclusive && !loan.exclusive) return false;
    if (creates.includes(loan.local) || storage.via.includes(loan.local)) return false;
    return this.clash(storage, loan.storage);
  }

  /**
   * Nothing writes what the reference names while it is live, so it stands for the value
   * the place had when the reference was made.
   */
  isStable(local: MirLocalId): boolean {
    return this.keeps(this.aliases.of(local), local);
  }

  /** Nothing writes the place while the local is live. */
  keeps(named: Storage, local: MirLocalId): boolean {
    let stable = true;
    forEachStmt(this.body.block, (stmt) => {
      if (!stable) return;
      const accesses = this.accesses(stmt);
      const held = accesses.some((access) => access.held && access.storage.via.includes(local));
      // The body of a loop does not write the array, also on a path that leaves the loop.
      const iterated = this.loansIn(this.inside.get(stmt) ?? []).some(({ storage }) => storage.via.includes(local));
      if (!held && !iterated && !this.isLiveAt(stmt, local)) return;
      const callee = calleeOf(stmt);
      const called = callee !== null && this.effects.of(callee).writes.some((written) => placesOverlap(written, named.place));
      const own = accesses.some(({ storage, effect, creates, held: lent, lentTo }) => {
        if (effect === "update" && lentTo !== null) {
          const met = this.aliases.meet(storage, named);
          return met !== null && this.effects.written(lentTo.callee, lentTo.param, met[0]).some((written) => placesOverlap(written, met[1]));
        }
        // A reference for a call is written by it, one that is bound by its own uses.
        const writes = effect === "write" || (effect === "update" && (lent || creates.length === 0));
        return writes && this.overlap(storage, named);
      });
      stable = !called && !own;
    });
    return stable;
  }

  /**
   * How the value at the place can leave it at that moment; null when it is read again,
   * is borrowed, or is in storage that has to keep a value. The uses of the reference
   * local `ignore` do not count: they would be uses of the new owner.
   */
  give(place: Place, moment: Moment, ignore: MirLocalId | null = null): Giving | null {
    const way = this.waysOut(place, moment, ignore).find(({ given }) => this.keeping(moment, given, ignore).length === 0);
    return way === undefined ? null : { how: way.how, place: way.given.written };
  }

  /** The references that alone keep the value from leaving its place. Empty when it can leave, and when it could not without them. */
  keepers(place: Place, stmt: MirStmt): readonly Loan[] {
    const moment: Moment = { kind: "after", stmt };
    const [first, ...others] = this.waysOut(place, moment, null).map(({ given }) => this.keeping(moment, given, null));
    return first === undefined || others.some((keeping) => keeping.length === 0) ? [] : first;
  }

  /** How the value could leave a place no reference borrows, the best way first. */
  private waysOut(place: Place, moment: Moment, ignore: MirLocalId | null): readonly WayOut[] {
    const { stmt } = moment;
    const written = this.aliases.resolve(place);
    const { place: stored, via } = written;
    const tagged = downcastOf(stored);
    const queries = tagged === null ? [stored] : [stored, tagged];
    const liveness = ignore === null ? this.placeLiveness : this.newLiveness(queries, ignore);
    const isDead = (part: Place) => !(moment.kind === "after" ? liveness.afterValue(stmt, part) : liveness.entry(moment.block, part));
    if (!isDead(stored) || this.readBeside(stmt, written)) return [];

    const { locals } = this.body.fn;
    const { base } = stored;
    const isOwn = base.kind === "local" && locals.get(base.local).binding === "value";
    const direct = { written: stored, place: stored, via: [], below: [] };
    const ways: WayOut[] = [];
    // A value without one of its parts has no variant any more: the whole is not used again, and no part is stored back.
    const keepsTag = tagged !== null && (moment.kind === "after" ? !isDead(tagged) : this.writesPart(tagged));
    if (isOwn && !stored.proj.some(({ kind }) => kind === "index") && !keepsTag) ways.push({ how: "move", given: direct });
    if (!this.cx.defaultable(stored.ty) || !(isOwn || this.isExclusive(stored))) return ways;
    // A reference that is exclusive anyway reaches the place without a second name for it.
    if (via.every((local) => local !== ignore && locals.get(local).binding === "mut")) ways.push({ how: "take", given: { ...written, written: place } });
    if (!this.aliases.hasPosition(stored)) ways.push({ how: "take", given: direct });
    return ways;
  }

  private writesPart(tagged: Place): boolean {
    let found = false;
    forEachStmt(this.body.block, (stmt) => {
      const writes = this.accesses(stmt).filter(({ effect, exclusive }) => exclusive && effect !== "read");
      found ||= writes.some(({ storage: { place } }) => place.proj.length > tagged.proj.length && placesOverlap(place, tagged));
    });
    return found;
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

  /** Another operand of the statement, or the function it calls, reads what the place holds. */
  private readBeside(stmt: MirStmt, given: Storage): boolean {
    const callee = calleeOf(stmt);
    if (callee !== null && this.effects.of(callee).reads.some((read) => placesOverlap(read, given.place))) return true;
    const reads = this.accesses(stmt).filter(({ effect, creates }) => effect !== "write" && creates.length === 0);
    return reads.filter(({ storage }) => this.overlap(storage, given)).length > 1;
  }

  /**
   * The live references that borrow the place, other than the ones it is reached through.
   * Values leave their places after the statement has read its copies: see modes.ts. What
   * it lends or reaches through an exclusive reference comes later.
   */
  private keeping(moment: Moment, given: Storage, ignore: MirLocalId | null): readonly Loan[] {
    const { stmt } = moment;
    const isShared = (local: MirLocalId) => this.body.fn.locals.get(local).binding === "ref";
    const ending = this.loansThrough(this.accesses(stmt).filter(({ held, storage: { via } }) => held || !via.every(isShared)));
    const live = moment.kind === "after" ? this.loansAt(stmt) : this.loansIn(this.live.entry(moment.block));
    const loans = [...live, ...ending, ...this.loansIn(this.inside.get(stmt) ?? [])];
    return loans.filter(({ local, storage }) => {
      // What was derived from the new owner refers to it afterwards.
      const derived = ignore !== null && storage.via.includes(ignore);
      return !derived && !given.via.includes(local) && this.clash(storage, given);
    });
  }

  /** One solution answers for every place a statement reads. */
  private get placeLiveness(): PlaceLiveness {
    this.liveness ??= this.newLiveness(this.givers(), null);
    return this.liveness;
  }

  /** Every place a statement reads, with what its downcasts are applied to: what `give` can be asked about. */
  private givers(): readonly Place[] {
    const places: Place[] = [];
    const add = (place: Place) => {
      if (!places.some((known) => samePlace(known, place))) places.push(place);
    };
    forEachStmt(this.body.block, (stmt) => {
      for (const { storage, effect } of this.accesses(stmt)) {
        if (effect !== "read" || this.cx.copyable(storage.place.ty)) continue;
        add(storage.place);
        const tagged = downcastOf(storage.place);
        if (tagged !== null) add(tagged);
      }
    });
    return places;
  }

  private newLiveness(queries: readonly Place[], ignore: MirLocalId | null): PlaceLiveness {
    const { cx, body, aliases, effects } = this;
    return new PlaceLiveness(body.fn, body.block, storageModel(cx, body, aliases, effects, ignore), queries);
  }
}

/** The value the first downcast of the place is applied to. The type stays that of the place: only the storage counts. */
function downcastOf(place: Place): Place | null {
  const at = place.proj.findIndex(isDowncast);
  return at < 0 ? null : { ...place, proj: place.proj.slice(0, at) };
}

/**
 * What a reference to a place borrows in Rust. An element of a `Vec`, of a capacity
 * buffer or of a pool is behind a method of the whole, and so is the payload of an enum
 * behind a pattern. The elements of a fixed array are not told apart, their fields are.
 */
function borrowedPart(cx: OwnershipContext, { fn }: Body, place: Place): Place {
  const env = cx.env(fn);
  const { base, proj } = place;
  const end = proj.findIndex((step, i) => {
    switch (step.kind) {
      case "index":
        return cx.types.get(placeType(env, base, proj.slice(0, i))).kind !== "fixed";
      case "unit":
        return step.instance.kind !== "const";
      case "some":
      case "variant":
      case "variantField":
        return true;
      case "field":
      case "tupleField":
      case "inner":
      case "cell":
        return false;
      default:
        return unreachable(step, "projection");
    }
  });
  return forgetIndices(end < 0 ? place : { ...place, proj: proj.slice(0, end) }, (operand) => operand.kind !== "const" || operand.value.kind !== "singleton");
}
