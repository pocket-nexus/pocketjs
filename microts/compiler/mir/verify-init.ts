/**
 * Definite initialisation: a forward dataflow over the structured body of a function.
 * A reference local that is declared without a value gets one where it is bound to a place.
 *
 * Two sets of locals flow along every path: those that hold a value on all paths to a
 * point, and those that hold one on some path. A join intersects the first and unites
 * the second. A point control cannot reach has no state and does not take part in a join.
 *
 * One walk visits each statement once. What holds on all paths at the first entry of a
 * loop holds at each later one: no statement takes the value of an outer local away.
 * What holds on some path grows once, by the outer locals one turn assigns. Those locals
 * have a value at every point a later turn reaches, so the walk adds them afterwards to
 * the findings in the body and to every state that leaves the loop.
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
  /**
   * Assignments to a whole local that may hold a value already; any other one initialises
   * it. For a reference local, the bindings that can end another one.
   */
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

/** A `break` or `continue` whose target the walk has not left yet. */
interface Jump {
  readonly kind: "break" | "continue";
  readonly label: LabelId;
  readonly state: State;
}

/** An assignment to a whole local. */
interface Assignment extends LocalUse {
  /** The local may hold a value already. */
  overwrites: boolean;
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

/** The ways control leaves a labelled body. Null: control does not leave it that way. */
interface Exits {
  readonly end: State | null;
  readonly breaks: State | null;
  readonly continues: State | null;
}

class InitAnalysis {
  private readonly uninitialised: LocalUse[] = [];
  private readonly assignments: Assignment[] = [];
  private readonly openSorts: MirStmt[] = [];
  private readonly before = new Map<MirStmt, BitSet<MirLocalId>>();
  private jumps: Jump[] = [];

  constructor(private readonly fn: MirFn) {}

  run(): InitFacts {
    const { body, locals, params } = this.fn;
    const start: State = { all: BitSet.of(locals.length, params), some: BitSet.of(locals.length, params) };
    const end = body === null ? null : this.block(body, start);
    const { uninitialised, openSorts, before } = this;
    const overwrites = this.assignments.filter((assignment) => assignment.overwrites).map(({ local, stmt }) => ({ local, stmt }));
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
        this.assignments.push({ local, stmt, overwrites: state.some.has(local) });
        give(state, local);
        return state;
      }
      case "eval":
      case "note":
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
      case "continue":
        this.jumps.push({ kind: stmt.kind, label: stmt.label, state });
        return null;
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

  /** `next` is the state at the end of a turn. */
  private repeat(stmt: MirStmt, { label, body, given, result }: Repeated, entry: State): { readonly next: State | null; readonly breaks: State | null } {
    const firstAssignment = this.assignments.length;
    const firstJump = this.jumps.length;
    const start = copy(entry);
    for (const local of given) give(start, local);
    const { end, breaks, continues } = this.labelled(label, body, start);
    if (result !== undefined && end !== null && !end.all.has(result)) this.openSorts.push(stmt);
    const next = join(end, continues);
    if (next === null) return { next, breaks };

    // The locals the statement and its body declare do not count: each turn declares them anew.
    const grown = next.some.clone();
    grown.subtract(entry.some);
    forEachDeclaredLocal(stmt, (local) => grown.clear(local));
    forEachStmt(body, (inner) => forEachDeclaredLocal(inner, (local) => grown.clear(local)));
    if (grown.isEmpty) return { next, breaks };
    for (const assignment of this.assignments.slice(firstAssignment)) assignment.overwrites ||= grown.has(assignment.local);
    for (const jump of this.jumps.slice(firstJump)) jump.state.some.unionWith(grown);
    next.some.unionWith(grown);
    breaks?.some.unionWith(grown);
    return { next, breaks };
  }

  /** Takes the jumps to the label out of those that are open. */
  private labelled(label: LabelId | null, body: MirBlock, entry: State): Exits {
    const outer = this.jumps;
    this.jumps = [];
    const end = this.block(body, entry);
    const inner = this.jumps;
    this.jumps = outer;
    let breaks: State | null = null;
    let continues: State | null = null;
    for (const jump of inner) {
      if (jump.label !== label) outer.push(jump);
      else if (jump.kind === "break") breaks = join(breaks, jump.state);
      else continues = join(continues, jump.state);
    }
    return { end, breaks, continues };
  }

  private uses(stmt: MirStmt, state: State): void {
    forEachPlace(stmt, this.fn, (place, access) => {
      const { base } = place;
      if (base.kind !== "local" || state.all.has(base.local)) return;
      // A write below a local changes a part of a value that must be there.
      if (access === "name" || (access === "write" && place.proj.length === 0)) return;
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
