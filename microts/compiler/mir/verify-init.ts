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
import { coversEveryValue, type VariantTables } from "./verify-match.ts";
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
  /** For each statement control can reach, the locals that hold a value before it runs. */
  readonly before: ReadonlyMap<MirStmt, BitSet<MirLocalId>>;
  /** Control can reach the end of the body. */
  readonly endReachable: boolean;
}

/**
 * `tables` gives the variants of unions, sums and enums. Without it a `match` over all
 * variants of such a type counts as one that may run no arm, which gives fewer
 * initialised locals, never more.
 */
export function definiteInit(fn: MirFn, tables?: VariantTables): InitFacts {
  return new InitAnalysis(fn, tables).run();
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

class InitAnalysis {
  private uninitialised: LocalUse[] = [];
  private overwrites: LocalUse[] = [];
  private readonly before = new Map<MirStmt, BitSet<MirLocalId>>();
  private readonly enclosing = new Map<LabelId, Exits>();

  constructor(
    private readonly fn: MirFn,
    private readonly tables: VariantTables | undefined,
  ) {}

  run(): InitFacts {
    const { body, locals, params } = this.fn;
    const start: State = { all: BitSet.of(locals.length, params), some: BitSet.of(locals.length, params) };
    const end = body === null ? null : this.block(body, start);
    const { uninitialised, overwrites, before } = this;
    return { uninitialised, overwrites, before, endReachable: end !== null };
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
        const ends = stmt.arms.map((arm) => this.block(arm.body, state));
        return ends.reduce(join, coversEveryValue(stmt, this.tables) ? null : state);
      }
      case "loop":
        return this.loop(stmt.label, stmt.body, state, []).breaks;
      case "forRange":
        return this.counted(stmt.label, stmt.body, state, [stmt.local]);
      case "forEach":
        return this.counted(stmt.label, stmt.body, state, stmt.index === null ? [stmt.item] : [stmt.item, stmt.index]);
      case "block": {
        if (stmt.label === null) return this.block(stmt.body, state);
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
  private counted(label: LabelId, body: MirBlock, entry: State, variables: readonly MirLocalId[]): State | null {
    const { next, breaks } = this.loop(label, body, entry, variables);
    return join(join(entry, next), breaks);
  }

  /**
   * `next` is the state at the end of a turn. What holds on all paths at the first entry
   * holds at each later one: no statement takes the value of an outer local away. What
   * holds on some path can grow once, by what one turn assigns, so a second pass over
   * the body sees the final state. The findings of the first pass are dropped then. The
   * locals of the body itself do not count: each turn declares them anew.
   */
  private loop(label: LabelId, body: MirBlock, entry: State, variables: readonly MirLocalId[]): { readonly next: State | null; readonly breaks: State | null } {
    const turn = (some: BitSet<MirLocalId>) => {
      const state: State = { all: entry.all.clone(), some: some.clone() };
      for (const variable of variables) give(state, variable);
      const { end, breaks, continues } = this.labelled(label, body, state);
      return { next: join(end, continues), breaks };
    };
    const { uninitialised, overwrites } = this;
    const found = [uninitialised.length, overwrites.length] as const;
    const first = turn(entry.some);
    if (first.next === null) return first;
    const grown = first.next.some.clone();
    forEachStmt(body, (stmt) => forEachDeclaredLocal(stmt, (local) => grown.clear(local)));
    for (const variable of variables) grown.clear(variable);
    grown.unionWith(entry.some);
    if (grown.equals(entry.some)) return first;
    uninitialised.length = found[0];
    overwrites.length = found[1];
    return turn(grown);
  }

  private labelled(label: LabelId, body: MirBlock, entry: State): Exits & { readonly end: State | null } {
    const exits: Exits = { breaks: null, continues: null };
    this.enclosing.set(label, exits);
    const end = this.block(body, entry);
    this.enclosing.delete(label);
    return { ...exits, end };
  }

  private uses(stmt: MirStmt, state: State): void {
    forEachPlace(stmt, (place, access) => {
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
