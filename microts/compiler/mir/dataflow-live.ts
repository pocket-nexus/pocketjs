/**
 * Liveness of locals and of places, on the solver of dataflow.ts.
 *
 * A local is live where a later use may need what it holds. A place is live where what
 * it holds may be read before it is replaced. Both follow every path, the next turn of a
 * loop included, so "not live" means "on no path".
 */

import { bug, unreachable } from "../support/assert.ts";
import type { MirLocalId } from "../support/ids.ts";
import { BitTree } from "./bit-tree.ts";
import { type BackwardProblem, type BackwardResult, type Exit, solveBackward } from "./dataflow.ts";
import { containsPlace, forgetIndices, forgetLocal, indexLocals } from "./dataflow-places.ts";
import type { MirBlock, MirFn, MirProgram, MirStmt, Place } from "./nodes.ts";
import { placesOverlap } from "./place.ts";
import { PlaceTree } from "./place-tree.ts";
import { calleesOf } from "./verify-refs.ts";
import { forEachDeclaredLocal, forEachPlace, type PlaceAccess, rvalueOf } from "./walk.ts";

// ------------------------------------------------------------------------------------
// Locals
// ------------------------------------------------------------------------------------

export interface LocalLivenessOptions {
  /** The local a statement uses each time its body starts again: a loop goes on to the next element through a reference. Default: none. */
  readonly iterates?: (loop: MirStmt) => MirLocalId | null;
  /** The locals the states tell about. Default: all. */
  readonly tracks?: (local: MirLocalId) => boolean;
  readonly work?: WorkCounter;
}

/** Counts the steps of a solution. The time it takes is in proportion to them. */
export interface WorkCounter {
  count(steps: number): void;
}

export type LocalLiveness = BackwardResult<BitTree<MirLocalId>>;

/**
 * A write to a reference local is a write to what it names, and so a use of the local.
 * An assignment that makes it name a place is none: the local is not live before it.
 * The body has to be present.
 */
export function liveLocals(fn: MirFn, body: MirBlock, { iterates = () => null, tracks = () => true, work }: LocalLivenessOptions = {}): LocalLiveness {
  const { locals } = fn;
  return solveBackward(body, {
    bottom: () => new BitTree(locals.length),
    copy: (state) => state.clone(),
    join: (into, from) => into.unionWith(from),
    exit: () => new BitTree(locals.length),
    stmt: (stmt, state) => {
      work?.count(1);
      if (stmt.kind === "let") state.clear(stmt.local);
      if (stmt.kind === "unwrap") for (const { local } of stmt.binds) state.clear(local);
      const uses: MirLocalId[] = [];
      forEachPlace(stmt, fn, ({ base, proj }, access) => {
        if (base.kind !== "local" || !tracks(base.local)) return;
        const replaced = access === "name" || (access === "write" && proj.length === 0 && locals.get(base.local).binding === "value");
        if (replaced) state.clear(base.local);
        else uses.push(base.local);
      });
      for (const local of uses) state.set(local);
    },
    enter: (stmt, block, state) => {
      for (const local of declaredFor(stmt, block)) state.clear(local);
    },
    turn: (loop, state) => {
      const local = iterates(loop);
      if (local !== null) state.set(local);
    },
  });
}

/**
 * The live locals, and those they need in turn: what a reference was derived from is in
 * use as long as the reference. What a reference local that is declared without a value
 * needs depends on the path, so the question is asked where the locals are live.
 */
export function withSources(live: Iterable<MirLocalId>, sources: (local: MirLocalId) => readonly MirLocalId[]): ReadonlySet<MirLocalId> {
  const found = new Set(live);
  // The iteration reaches what is added while it runs.
  for (const local of found) for (const source of sources(local)) found.add(source);
  return found;
}

/** The locals a statement declares for one of its blocks. */
function declaredFor(stmt: MirStmt, block: MirBlock): readonly MirLocalId[] {
  if (stmt.kind === "match") return (stmt.arms.find((arm) => arm.body === block)?.binds ?? []).map(({ local }) => local);
  const found: MirLocalId[] = [];
  forEachDeclaredLocal(stmt, (local) => void found.push(local));
  return found;
}

// ------------------------------------------------------------------------------------
// Places
// ------------------------------------------------------------------------------------

export type StorageEffect =
  /** What the place holds, or a part of it, is read. */
  | "read"
  /** The length of the array at the place is read, and no element. */
  | "length"
  /** The value of the whole place is replaced. */
  | "write";

export interface StorageAccess {
  readonly place: Place;
  readonly effect: StorageEffect;
  /** The reference locals the place is reached through. Default: none. */
  readonly via?: readonly MirLocalId[];
}

/** What the statements of a function do to storage. */
export interface StorageModel {
  /** The accesses of the own part of a statement in the order of evaluation. A read and write is a "read". */
  accesses(stmt: MirStmt): readonly StorageAccess[];
  /** The place is read after the function has returned. */
  outlives(place: Place): boolean;
}

/**
 * The accesses a function shows by itself. A call reads every part of each capability of
 * the callee. Places are taken as written: for a reference local a place below it stands
 * for itself and not for the storage it names.
 */
export function plainStorage(program: MirProgram, fn: MirFn): StorageModel {
  return {
    accesses: (stmt) => {
      const value = rvalueOf(stmt);
      const found: StorageAccess[] = [];
      for (const callee of value === null ? [] : calleesOf(value)) {
        for (const { cap } of program.fns.get(callee).caps) found.push({ place: { base: { kind: "cap", cap }, proj: [], ty: fn.ret }, effect: "read" });
      }
      forEachPlace(stmt, fn, (place, access) => void found.push({ place, effect: effectOf(access) }));
      return found;
    },
    outlives: ({ base }) => base.kind !== "local" || fn.locals.get(base.local).binding !== "value",
  };
}

function effectOf(access: PlaceAccess): StorageEffect {
  switch (access) {
    case "write":
    // The places below a reference local stand for what it names from here on.
    case "name":
      return "write";
    case "read":
    case "bind":
    case "move":
    case "readWrite":
    case "borrow":
    case "borrowMut":
      return "read";
    default:
      return unreachable(access, "place access");
  }
}

/** Asks about a place as if what happens through the reference locals did not happen. */
export interface QueryWithout {
  readonly place: Place;
  readonly without: readonly MirLocalId[];
}

/** What is known about the paths of a body beside its statements. */
export interface PathFacts {
  /** The blocks no execution starts. Default: none. */
  readonly unreached?: ReadonlySet<MirBlock>;
  /**
   * References to the element a loop is at. They stand for its position: see `elementOf`. A
   * loop comes to each element once, and nothing adds or removes one while it runs, so its
   * later turns read the element of this one only by another name. Default: none.
   */
  readonly items?: ReadonlySet<MirLocalId>;
}

interface Entry {
  readonly place: Place;
  readonly without: readonly MirLocalId[];
  readonly index: number;
}

/** The entries a read or a write of a place makes live. */
interface Reached {
  /** A read needs the places it overlaps, and a read of a length those around it alone. */
  readonly read: BitTree;
  readonly around: BitTree;
  /** What is around a written part keeps its other parts. */
  readonly outside: BitTree;
}

/** What an entry becomes when a local in it is forgotten. */
interface Forgotten {
  readonly index: number;
  readonly general: number;
}

/**
 * Liveness of a fixed list of places. A place names its elements by the locals in its
 * index operands; going back over an assignment to such a local, the element is any one.
 *
 * One solution answers for all of them: a statement changes the entries of the places it
 * touches, which the tree finds, and leaves the others alone.
 */
export class PlaceLiveness {
  private readonly table: Entry[] = [];
  private readonly tree = new PlaceTree<Entry>();
  private readonly byLocal = new Map<MirLocalId, Forgotten[]>();
  private readonly leftOut = new Map<MirLocalId, Entry[]>();
  /** For each item of a loop the places in the element of a turn, and as entries that leave the item out what the turns after it do to them. */
  private readonly byItem = new Map<MirLocalId, Forgotten[]>();
  private readonly reached = new PlaceTree<Reached>();
  private readonly result: BackwardResult<BitTree>;
  /** What is read after the function has returned. */
  private readonly outliving: BitTree;
  private readonly stores = new Map<MirStmt, readonly StorageAccess[]>();

  constructor(
    fn: MirFn,
    body: MirBlock,
    private readonly model: StorageModel,
    queries: readonly Place[],
    without: readonly QueryWithout[] = [],
    private readonly work?: WorkCounter,
    private readonly facts: PathFacts = {},
  ) {
    for (const place of queries) this.add(place, []);
    for (const query of without) this.add(query.place, query.without);
    this.outliving = new BitTree(this.table.length);
    for (const { place, index } of this.table) if (model.outlives(place)) this.outliving.set(index);
    const problem: BackwardProblem<BitTree> = {
      bottom: () => new BitTree(this.table.length),
      copy: (state) => state.clone(),
      join: (into, from) => into.unionWith(from),
      exit: (by) => this.exit(by),
      stmt: (stmt, state) => {
        work?.count(1);
        if (stmt.kind === "let") this.declare(stmt.local, state);
        if (stmt.kind === "unwrap") for (const { local } of stmt.binds) this.declare(local, state);
        for (const access of model.accesses(stmt).toReversed()) this.pass(access, fn, state);
      },
      enter: (stmt, block, state) => {
        for (const local of declaredFor(stmt, block)) this.declare(local, state);
      },
      turn: (loop, state) => {
        for (const { index, general } of loop.kind === "forEach" ? (this.byItem.get(loop.item) ?? []) : []) {
          if (state.has(general)) state.set(index);
          else state.clear(index);
        }
      },
      starts: (block) => this.facts.unreached?.has(block) !== true,
    };
    this.result = solveBackward(body, problem);
  }

  /** After the statement has evaluated its operands and its value, and before it stores. */
  afterValue(stmt: MirStmt, place: Place, without: readonly MirLocalId[] = []): boolean {
    const entry = this.find(place, without);
    let live = this.result.within(stmt).has(entry.index);
    for (const access of this.storesOf(stmt)) live = afterStore(access, entry) ?? live;
    return live;
  }

  /** Between the own part of a statement and its blocks. */
  within(stmt: MirStmt, place: Place): boolean {
    return this.result.within(stmt).has(this.find(place, []).index);
  }

  entry(block: MirBlock, place: Place, without: readonly MirLocalId[] = []): boolean {
    return this.result.entry(block).has(this.find(place, without).index);
  }

  private storesOf(stmt: MirStmt): readonly StorageAccess[] {
    let stores = this.stores.get(stmt);
    if (stores === undefined) this.stores.set(stmt, (stores = this.model.accesses(stmt).filter(({ effect }) => effect === "write")));
    return stores;
  }

  private find(place: Place, without: readonly MirLocalId[]): Entry {
    return this.known(place, without) ?? bug("the liveness of a place that was not asked for");
  }

  private known(place: Place, without: readonly MirLocalId[]): Entry | undefined {
    return this.tree.at(place).find((entry) => entry.without.length === without.length && entry.without.every((local, i) => local === without[i]));
  }

  /** Adds the place and what it becomes when the locals in it are forgotten. */
  private add(place: Place, without: readonly MirLocalId[]): Entry {
    const known = this.known(place, without);
    if (known !== undefined) return known;
    const entry = { place, without, index: this.table.length };
    this.table.push(entry);
    this.tree.add(place, entry);
    for (const local of without) {
      const others = this.leftOut.get(local);
      if (others === undefined) this.leftOut.set(local, [entry]);
      else others.push(entry);
    }
    for (const local of new Set(indexLocals(place))) {
      const forgotten = { index: entry.index, general: this.add(forgetLocal(place, local), without).index };
      const others = this.byLocal.get(local);
      if (others === undefined) this.byLocal.set(local, [forgotten]);
      else others.push(forgotten);
      if (this.facts.items?.has(local) !== true || without.includes(local)) continue;
      const passed = { index: entry.index, general: this.add(forgetLocal(place, local), [...without, local]).index };
      const turns = this.byItem.get(local);
      if (turns === undefined) this.byItem.set(local, [passed]);
      else turns.push(passed);
    }
    return entry;
  }

  private exit(by: Exit): BitTree {
    return by === "trap" ? new BitTree(this.table.length) : this.outliving.clone();
  }

  private pass(access: StorageAccess, fn: MirFn, state: BitTree): void {
    const { place, effect, via } = access;
    const reached = this.reachedFrom(place);
    // Entries that leave the access out stay as they are.
    const kept = (via ?? []).flatMap((local) => this.leftOut.get(local) ?? []).map(({ index }) => ({ index, live: state.has(index) }));
    state.unionWith(effect === "write" ? reached.outside : effect === "length" ? reached.around : reached.read);
    if (effect === "write") {
      const inside = this.tree.within(place);
      this.work?.count(inside.length);
      for (const entry of inside) if (afterStore(access, entry) === false) state.clear(entry.index);
    }
    this.work?.count(1 + kept.length);
    for (const { index, live } of kept) {
      if (live) state.set(index);
      else state.clear(index);
    }
    const { base, proj } = place;
    if (effect === "write" && base.kind === "local" && proj.length === 0 && fn.locals.get(base.local).binding === "value") this.forget(base.local, state, via);
  }

  /** An element at a position a local holds may be any other one, so all such elements reach the same entries. */
  private reachedFrom(place: Place): Reached {
    const general = forgetIndices(place, (operand) => operand.kind !== "const");
    let reached = this.reached.at(general)[0];
    if (reached === undefined) {
      const entries = this.tree.overlapping(general);
      this.work?.count(entries.length);
      const setOf = (holds: (entry: Entry) => boolean) => {
        const set = new BitTree(this.table.length);
        for (const entry of entries) if (holds(entry)) set.set(entry.index);
        return set;
      };
      const { length } = place.proj;
      reached = { read: setOf(() => true), around: setOf((entry) => entry.place.proj.length <= length), outside: setOf((entry) => entry.place.proj.length < length) };
      this.reached.add(general, reached);
    }
    return reached;
  }

  /** The local has another value before this point. */
  private forget(local: MirLocalId, state: BitTree, via: readonly MirLocalId[] | undefined): void {
    for (const { index, general } of this.byLocal.get(local) ?? []) {
      if (isLeftOut(via, this.table[index]?.without ?? [])) continue;
      if (state.has(general)) state.set(index);
      else state.clear(index);
    }
  }

  /** Before its declaration the local does not exist, and as an index it had another value. */
  private declare(local: MirLocalId, state: BitTree): void {
    // Every place below the local overlaps the whole of it, and no other place does.
    for (const { index } of this.tree.below(local)) state.clear(index);
    this.forget(local, state, undefined);
  }
}

/** Whether the place of the entry is live before a store when it is not read by the statement. Null when the store says nothing about it. */
function afterStore({ place: written, via }: StorageAccess, { place, without }: Entry): boolean | null {
  if (isLeftOut(via, without)) return null;
  if (containsPlace(written, place)) return false;
  // What is around the written part keeps its other parts.
  return place.proj.length < written.proj.length && placesOverlap(place, written) ? true : null;
}

function isLeftOut(via: readonly MirLocalId[] | undefined, without: readonly MirLocalId[]): boolean {
  return without.some((local) => via?.includes(local) === true);
}
