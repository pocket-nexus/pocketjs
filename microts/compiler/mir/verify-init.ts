/**
 * Definite initialisation: a forward dataflow over the structured body of a function.
 *
 * Two sets of locals flow along every path: those that hold a value on all paths to a
 * point, and those that hold one on some path. A join intersects the first and unites
 * the second. A point control cannot reach has no state and does not take part in a join.
 *
 * The analysis expects the scopes and the labels of the body to be valid.
 */

import { unreachable } from "../support/assert.ts";
import { BitSet } from "../support/bitset.ts";
import type { LabelId, MirLocalId } from "../support/ids.ts";
import type { MirBlock, MirFn, MirStmt, Place } from "./nodes.ts";
import { forEachDeclaredLocal, forEachPlace, forEachStmt } from "./walk.ts";

export interface LocalUse {
  readonly local: MirLocalId;
  readonly stmt: MirStmt;
}

export interface InitFacts {
  /** Uses of a local that has no value on some path to the use. */
  readonly uninitialised: readonly LocalUse[];
  /** Assignments to a whole local that may hold a value already; any other one initialises it. */
  readonly overwrites: readonly LocalUse[];
  /** The `sortBy` statements whose body can end without a value in the result. */
  readonly openSorts: readonly MirStmt[];
  /** For each statement control can reach, the locals that hold a value before it runs. */
  readonly before: ReadonlyMap<MirStmt, BitSet<MirLocalId>>;
  /** Control can reach the end of the body. */
  readonly endReachable: boolean;
}

/**
 * Execution continues after a `match` that is not exhaustive even when its arms cover
 * every value: the flag says what the output is, and the rule "match-exhaustive" checks it.
 */
export function definiteInit(fn: MirFn): InitFacts {
  return new InitAnalysis(fn).run();
}

interface State {
  readonly all: BitSet<MirLocalId>;
  readonly some: BitSet<MirLocalId>;
}

/** What leaves a labelled statement early. Null: nothing does. */
interface Exits {
  breaks: State | null;
  continues: State | null;
}

interface Repeated {
  /** Null for the body of a `sortBy`, which no jump names. */
  readonly label: LabelId | null;
  readonly body: MirBlock;
  /** Locals that have a value when a turn starts. */
  readonly given: readonly MirLocalId[];
  /** The local each turn has to assign. */
  readonly result?: MirLocalId;
}

class InitAnalysis {
  private uninitialised: LocalUse[] = [];
  private overwrites: LocalUse[] = [];
  private openSorts: MirStmt[] = [];
  private readonly before = new Map<MirStmt, BitSet<MirLocalId>>();
  private readonly enclosing = new Map<LabelId, Exits>();

  constructor(private readonly fn: MirFn) {}

  run(): InitFacts {
    const { body, locals, params } = this.fn;
    const start: State = { all: BitSet.of(locals.length, params), some: BitSet.of(locals.length, params) };
    const end = body === null ? null : this.block(body, start);
    const { uninitialised, overwrites, openSorts, before } = this;
    return { uninitialised, overwrites, openSorts, before, endReachable: end !== null };
  }

  /** The state after the block. The argument is not changed. */
  private block({ stmts }: MirBlock, entry: State): State | null {
    let state: State | null = copy(entry);
    for (const stmt of stmts) {
      if (state === null) return null;
      this.before.set(stmt, state.all.clone());
      state = this.stmt(stmt, state);
    }
    return state;
  }

  /** May change and return `state`. */
  private stmt(stmt: MirStmt, state: State): State | null {
    this.uses(stmt, state);
    switch (stmt.kind) {
      case "let":
        // In a second turn of a loop the local starts without a value again.
        if (stmt.value !== null) give(state, stmt.local);
        else {
          state.all.clear(stmt.local);
          state.some.clear(stmt.local);
        }
        return state;
      case "assign": {
        const local = wholeLocal(stmt.place);
        if (local === null) return state;
        if (state.some.has(local)) this.overwrites.push({ local, stmt });
        give(state, local);
        return state;
      }
      case "eval":
        return state;
      case "if":
        return join(this.block(stmt.then, state), stmt.else === null ? state : this.block(stmt.else, state));
      case "match": {
        const ends = stmt.arms.map(({ binds, body }) => {
          const inside = copy(state);
          for (const { local } of binds) give(inside, local);
          return this.block(body, inside);
        });
        return ends.reduce(join, stmt.exhaustive ? null : state);
      }
      case "unwrap":
        for (const { local } of stmt.binds) give(state, local);
        return state;
      case "loop":
        return this.repeat(stmt, { label: stmt.label, body: stmt.body, given: [] }, state).breaks;
      case "forRange":
        return this.counted(stmt, { label: stmt.label, body: stmt.body, given: [stmt.local] }, state);
      case "forEach":
        return this.counted(stmt, { label: stmt.label, body: stmt.body, given: stmt.index === null ? [stmt.item] : [stmt.item, stmt.index] }, state);
      case "sortBy":
        return this.counted(stmt, { label: null, body: stmt.body, given: [stmt.a, stmt.b], result: stmt.result }, state);
      case "block": {
        const { end, breaks } = this.labelled(stmt.label, stmt.body, state);
        return join(end, breaks);
      }
      case "break":
      case "continue": {
        const exits = this.enclosing.get(stmt.label);
        if (exits === undefined) return null;
        if (stmt.kind === "break") exits.breaks = join(exits.breaks, state);
        else exits.continues = join(exits.continues, state);
        return null;
      }
      case "return":
      case "trap":
        return null;
      default:
        return unreachable(stmt, "statement");
    }
  }

  /** A loop that ends after its last turn, which can be before the first. */
  private counted(stmt: MirStmt, repeated: Repeated, entry: State): State | null {
    const { next, breaks } = this.repeat(stmt, repeated, entry);
    return join(join(entry, next), breaks);
  }

  /**
   * `next` is the state at the end of a turn. What holds on all paths at the first entry
   * holds at each later one: no statement takes the value of an outer local away. What
   * holds on some path can grow once, by what one turn assigns, so a second pass over
   * the body sees the final state. The findings of the first pass are dropped then. The
   * locals the statement and its body declare do not count: each turn declares them anew.
   */
  private repeat(stmt: MirStmt, { label, body, given, result }: Repeated, entry: State): { readonly next: State | null; readonly breaks: State | null } {
    const turn = (some: BitSet<MirLocalId>) => {
      const state: State = { all: entry.all.clone(), some: some.clone() };
      for (const local of given) give(state, local);
      const { end, breaks, continues } = this.labelled(label, body, state);
      if (result !== undefined && end !== null && !end.all.has(result)) this.openSorts.push(stmt);
      return { next: join(end, continues), breaks };
    };
    const { uninitialised, overwrites, openSorts } = this;
    const found = [uninitialised.length, overwrites.length, openSorts.length] as const;
    const first = turn(entry.some);
    if (first.next === null) return first;
    const grown = first.next.some.clone();
    forEachDeclaredLocal(stmt, (local) => grown.clear(local));
    forEachStmt(body, (inner) => forEachDeclaredLocal(inner, (local) => grown.clear(local)));
    grown.unionWith(entry.some);
    if (grown.equals(entry.some)) return first;
    uninitialised.length = found[0];
    overwrites.length = found[1];
    openSorts.length = found[2];
    return turn(grown);
  }

  private labelled(label: LabelId | null, body: MirBlock, entry: State): Exits & { readonly end: State | null } {
    const exits: Exits = { breaks: null, continues: null };
    if (label === null) return { ...exits, end: this.block(body, entry) };
    this.enclosing.set(label, exits);
    const end = this.block(body, entry);
    this.enclosing.delete(label);
    return { ...exits, end };
  }

  private uses(stmt: MirStmt, state: State): void {
    forEachPlace(stmt, this.fn, (place, access) => {
      const { base } = place;
      if (base.kind !== "local" || state.all.has(base.local)) return;
      // A write below a local changes a part of a value that must be there.
      if (access === "write" && place.proj.length === 0) return;
      this.uninitialised.push({ local: base.local, stmt });
      // One report per cause: the code after the use counts the local as initialised.
      state.all.set(base.local);
    });
  }
}

/** The local an assignment gives a whole new value to. */
function wholeLocal({ base, proj }: Place): MirLocalId | null {
  return base.kind === "local" && proj.length === 0 ? base.local : null;
}

function give(state: State, local: MirLocalId): void {
  state.all.set(local);
  state.some.set(local);
}

function copy({ all, some }: State): State {
  return { all: all.clone(), some: some.clone() };
}

function join(a: State | null, b: State | null): State | null {
  if (a === null || b === null) return a ?? b;
  const { all, some } = copy(a);
  all.intersectWith(b.all);
  some.unionWith(b.some);
  return { all, some };
}
