/**
 * Liveness of locals and of places, on the solver of dataflow.ts.
 *
 * A local is live where a later use may need what it holds. A place is live where what
 * it holds may be read before it is replaced. Both follow every path, the next turn of a
 * loop included, so "not live" means "on no path".
 */

import { unreachable } from "../support/assert.ts";
import { BitSet } from "../support/bitset.ts";
import type { MirLocalId } from "../support/ids.ts";
import { type BackwardProblem, type BackwardResult, type Exit, solveBackward } from "./dataflow.ts";
import { containsPlace, forgetLocal, indexLocals, writtenAlike } from "./dataflow-places.ts";
import type { MirBlock, MirFn, MirProgram, MirStmt, Place } from "./nodes.ts";
import { placesOverlap } from "./place.ts";
import { calleesOf } from "./verify-refs.ts";
import { forEachDeclaredLocal, forEachPlace, type PlaceAccess, rvalueOf } from "./walk.ts";

// ------------------------------------------------------------------------------------
// Locals
// ------------------------------------------------------------------------------------

export interface LocalLivenessOptions {
  /** Locals whose value a use of the given one needs too: what a reference was derived from. Default: none. */
  readonly needs?: (local: MirLocalId) => readonly MirLocalId[];
  /** The local a statement uses each time its body starts again: a loop goes on to the next element through a reference. Default: none. */
  readonly iterates?: (loop: MirStmt) => MirLocalId | null;
}

export type LocalLiveness = BackwardResult<BitSet<MirLocalId>>;

/**
 * A write to a reference local is a write to what it names, and so a use of the local.
 * The body has to be present.
 */
export function liveLocals(fn: MirFn, body: MirBlock, { needs = () => [], iterates = () => null }: LocalLivenessOptions = {}): LocalLiveness {
  const { locals } = fn;
  const use = (state: BitSet<MirLocalId>, local: MirLocalId) => {
    if (!state.set(local)) return;
    for (const source of needs(local)) use(state, source);
  };
  return solveBackward(body, {
    bottom: () => new BitSet(locals.length),
    copy: (state) => state.clone(),
    join: (into, from) => into.unionWith(from),
    exit: () => new BitSet(locals.length),
    stmt: (stmt, state) => {
      if (stmt.kind === "let") state.clear(stmt.local);
      if (stmt.kind === "unwrap") for (const { local } of stmt.binds) state.clear(local);
      const uses: MirLocalId[] = [];
      forEachPlace(stmt, fn, ({ base, proj }, access) => {
        if (base.kind !== "local") return;
        const replaced = access === "write" && proj.length === 0 && locals.get(base.local).binding === "value";
        if (replaced) state.clear(base.local);
        else uses.push(base.local);
      });
      for (const local of uses) use(state, local);
    },
    enter: (stmt, block, state) => {
      for (const local of declaredFor(stmt, block)) state.clear(local);
    },
    turn: (loop, state) => {
      const local = iterates(loop);
      if (local !== null) use(state, local);
    },
  });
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

/**
 * Liveness of a fixed list of places. A place names its elements by the locals in its
 * index operands; going back over an assignment to such a local, the element is any one.
 */
export class PlaceLiveness {
  private readonly table: Place[] = [];
  private readonly result: BackwardResult<BitSet>;

  constructor(
    fn: MirFn,
    body: MirBlock,
    private readonly model: StorageModel,
    queries: readonly Place[],
  ) {
    for (const place of queries) this.add(place);
    const problem: BackwardProblem<BitSet> = {
      bottom: () => new BitSet(this.table.length),
      copy: (state) => state.clone(),
      join: (into, from) => into.unionWith(from),
      exit: (by) => this.exit(by),
      stmt: (stmt, state) => {
        if (stmt.kind === "let") this.declare(stmt.local, state);
        if (stmt.kind === "unwrap") for (const { local } of stmt.binds) this.declare(local, state);
        for (const access of model.accesses(stmt).toReversed()) this.pass(access, fn, state);
      },
      enter: (stmt, block, state) => {
        for (const local of declaredFor(stmt, block)) this.declare(local, state);
      },
    };
    this.result = solveBackward(body, problem);
  }

  /** After the statement has evaluated its operands and its value, and before it stores. */
  afterValue(stmt: MirStmt, place: Place): boolean {
    const state = this.result.within(stmt).clone();
    for (const { place: written, effect } of this.model.accesses(stmt)) if (effect === "write") this.store(written, state);
    return state.has(this.find(place));
  }

  /** Between the own part of a statement and its blocks. */
  within(stmt: MirStmt, place: Place): boolean {
    return this.result.within(stmt).has(this.find(place));
  }

  entry(block: MirBlock, place: Place): boolean {
    return this.result.entry(block).has(this.find(place));
  }

  private find(place: Place): number {
    return this.table.findIndex((known) => writtenAlike(known, place));
  }

  /** Adds the place and what it becomes when the locals in it are forgotten. */
  private add(place: Place): void {
    if (this.table.some((known) => writtenAlike(known, place))) return;
    this.table.push(place);
    for (const local of indexLocals(place)) this.add(forgetLocal(place, local));
  }

  private exit(by: Exit): BitSet {
    const state = new BitSet(this.table.length);
    if (by !== "trap") this.table.forEach((place, i) => void (this.model.outlives(place) && state.set(i)));
    return state;
  }

  private pass({ place, effect }: StorageAccess, fn: MirFn, state: BitSet): void {
    if (effect === "write") {
      this.store(place, state);
      const { base, proj } = place;
      if (base.kind === "local" && proj.length === 0 && fn.locals.get(base.local).binding === "value") this.forget(base.local, state);
      return;
    }
    this.table.forEach((known, i) => {
      if (!placesOverlap(known, place)) return;
      if (effect === "read" || known.proj.length <= place.proj.length) state.set(i);
    });
  }

  private store(written: Place, state: BitSet): void {
    this.table.forEach((known, i) => {
      if (containsPlace(written, known)) state.clear(i);
      // What is around the written part keeps its other parts.
      else if (known.proj.length < written.proj.length && placesOverlap(known, written)) state.set(i);
    });
  }

  /** The local has another value before this point. */
  private forget(local: MirLocalId, state: BitSet): void {
    this.table.forEach((known, i) => {
      if (!indexLocals(known).includes(local)) return;
      const general = forgetLocal(known, local);
      if (state.has(this.table.findIndex((other) => writtenAlike(other, general)))) state.set(i);
      else state.clear(i);
    });
  }

  /** Before its declaration the local does not exist, and as an index it had another value. */
  private declare(local: MirLocalId, state: BitSet): void {
    this.table.forEach(({ base }, i) => void (base.kind === "local" && base.local === local && state.clear(i)));
    this.forget(local, state);
  }
}
