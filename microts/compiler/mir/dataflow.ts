/**
 * A solver for dataflow problems over the structured bodies of MIR.
 *
 * A problem gives the join of two states and the effect of one statement. The effect of
 * a statement with blocks is that of its own operands alone: the condition, the
 * scrutinee, the bounds, the source, the target. The solver composes the effects along
 * `if`, `match`, loops, labelled blocks and jumps, and repeats a loop until its state is
 * stable. It changes no state a problem has handed out before copying it.
 *
 * The labels of the body have to be valid: a jump names an enclosing statement.
 */

import { bug, unreachable } from "../support/assert.ts";
import type { LabelId } from "../support/ids.ts";
import type { MirBlock, MirStmt } from "./nodes.ts";

export interface Lattice<S> {
  copy(state: S): S;
  /** Adds what `from` says to `into`. Returns whether `into` changed. */
  join(into: S, from: S): boolean;
}

type Of<K extends MirStmt["kind"]> = Extract<MirStmt, { readonly kind: K }>;
type Counted = Of<"forRange" | "forEach" | "sortBy">;
type Loop = Of<"loop"> | Counted;

// ------------------------------------------------------------------------------------
// Backward
// ------------------------------------------------------------------------------------

/** How control leaves a function. */
export type Exit = "end" | "return" | "trap";

export interface BackwardProblem<S> extends Lattice<S> {
  /** The state no path contributes to. */
  bottom(): S;
  exit(by: Exit): S;
  /** Turns the state after the own effect of the statement into the state before it. */
  stmt(stmt: MirStmt, state: S): void;
  /** Passes the locals the statement declares for one of its blocks: loop variables and the binds of an arm. */
  enter?(stmt: MirStmt, block: MirBlock, state: S): void;
  /** Turns the state at the start of the next turn of a loop into the state at the end of a turn. */
  turn?(loop: MirStmt, state: S): void;
  /** False: no execution starts the block. Its statements have states, and its start adds nothing to the one before it. Default: true. */
  starts?(block: MirBlock): boolean;
}

export interface BackwardResult<S> {
  /** After the statement and its blocks. For a jump: where it leads; for a `return` and a `trap`: outside the function. */
  after(stmt: MirStmt): S;
  /** Between the own effect of the statement and its blocks. For a statement without blocks the same as `after`. */
  within(stmt: MirStmt): S;
  before(stmt: MirStmt): S;
  /** Before the first statement of the block, where the locals declared for the block are in scope. */
  entry(block: MirBlock): S;
}

/** The states are those of the solver: a caller copies one before it changes it. */
export function solveBackward<S>(body: MirBlock, problem: BackwardProblem<S>): BackwardResult<S> {
  const solver = new Backward(problem);
  solver.block(body, problem.exit("end"));
  return solver;
}

interface Targets<S> {
  readonly break: S;
  readonly continue: S | null;
}

class Backward<S> implements BackwardResult<S> {
  private readonly afters = new Map<MirStmt, S>();
  private readonly withins = new Map<MirStmt, S>();
  private readonly befores = new Map<MirStmt, S>();
  private readonly entries = new Map<MirBlock, S>();
  /** The state at the head of each loop, where the next solution of the loop starts. */
  private readonly heads = new Map<MirStmt, S>();
  private readonly targets = new Map<LabelId, Targets<S>>();

  constructor(private readonly problem: BackwardProblem<S>) {}

  after(stmt: MirStmt): S {
    return this.afters.get(stmt) ?? unknownNode();
  }

  within(stmt: MirStmt): S {
    return this.withins.get(stmt) ?? unknownNode();
  }

  before(stmt: MirStmt): S {
    return this.befores.get(stmt) ?? unknownNode();
  }

  entry(block: MirBlock): S {
    return this.entries.get(block) ?? unknownNode();
  }

  /** The state at the start of the block. `out` is not changed. */
  block(block: MirBlock, out: S): S {
    let state = out;
    for (const stmt of block.stmts.toReversed()) state = this.stmt(stmt, state);
    if (this.problem.starts?.(block) === false) state = this.problem.bottom();
    this.entries.set(block, state);
    return state;
  }

  private stmt(stmt: MirStmt, out: S): S {
    const after = this.leaves(stmt) ?? out;
    const within = this.inside(stmt, after);
    const before = this.problem.copy(within);
    this.problem.stmt(stmt, before);
    this.afters.set(stmt, after);
    this.withins.set(stmt, within);
    this.befores.set(stmt, before);
    return before;
  }

  /** The state where a statement that does not go on to the next one leads. */
  private leaves(stmt: MirStmt): S | null {
    switch (stmt.kind) {
      case "break":
        return this.target(stmt.label).break;
      case "continue":
        return this.target(stmt.label).continue ?? bug("a continue names a block");
      case "return":
      case "trap":
        return this.problem.exit(stmt.kind);
      case "let":
      case "assign":
      case "eval":
      case "if":
      case "match":
      case "unwrap":
      case "loop":
      case "forRange":
      case "forEach":
      case "sortBy":
      case "block":
      case "note":
        return null;
      default:
        return unreachable(stmt, "statement");
    }
  }

  private target(label: LabelId): Targets<S> {
    return this.targets.get(label) ?? bug(`a jump to the label ${label} is outside its statement`);
  }

  private inside(stmt: MirStmt, out: S): S {
    const { problem } = this;
    switch (stmt.kind) {
      case "let":
      case "assign":
      case "eval":
      case "unwrap":
      case "break":
      case "continue":
      case "return":
      case "trap":
      case "note":
        return out;
      case "if": {
        const state = problem.copy(this.block(stmt.then, out));
        problem.join(state, stmt.else === null ? out : this.block(stmt.else, out));
        return state;
      }
      case "match": {
        const state = stmt.exhaustive ? problem.bottom() : problem.copy(out);
        for (const { body } of stmt.arms) problem.join(state, this.entered(stmt, body, out));
        return state;
      }
      case "block":
        if (stmt.label !== null) this.targets.set(stmt.label, { break: out, continue: null });
        return this.block(stmt.body, out);
      case "loop":
      case "forRange":
      case "forEach":
      case "sortBy":
        return this.loop(stmt, out);
      default:
        return unreachable(stmt, "statement");
    }
  }

  private entered(stmt: MirStmt, block: MirBlock, out: S): S {
    const state = this.problem.copy(this.block(block, out));
    this.problem.enter?.(stmt, block, state);
    return state;
  }

  /** The state at the head: another turn follows, or for a counted loop the statement after the loop. */
  private loop(stmt: Loop, out: S): S {
    const { problem } = this;
    const head = this.heads.get(stmt) ?? problem.bottom();
    this.heads.set(stmt, head);
    if (stmt.kind !== "loop") problem.join(head, out);
    for (;;) {
      const turn = problem.copy(head);
      problem.turn?.(stmt, turn);
      if (stmt.kind !== "sortBy") this.targets.set(stmt.label, { break: out, continue: turn });
      if (!problem.join(head, this.entered(stmt, stmt.body, turn))) return problem.copy(head);
    }
  }
}

// ------------------------------------------------------------------------------------
// Forward
// ------------------------------------------------------------------------------------

export interface ForwardProblem<S> extends Lattice<S> {
  /** The state at the start of the function. */
  start(): S;
  /** Turns the state before the own effect of the statement into the state after it. */
  stmt(stmt: MirStmt, state: S): void;
  /** Declares the locals of one of the blocks of the statement: loop variables and the binds of an arm. */
  enter?(stmt: MirStmt, block: MirBlock, state: S): void;
}

export interface ForwardResult<S> {
  /** Before the statement; undefined when control does not reach it. */
  before(stmt: MirStmt): S | undefined;
  /** At the end of the body; null when control does not reach it. */
  readonly end: S | null;
}

/** The states are those of the solver: a caller copies one before it changes it. */
export function solveForward<S>(body: MirBlock, problem: ForwardProblem<S>): ForwardResult<S> {
  const solver = new Forward(problem);
  const end = solver.block(body, problem.start());
  return { before: (stmt) => solver.befores.get(stmt), end };
}

/** Null is the state of a point control does not reach. */
class Forward<S> {
  readonly befores = new Map<MirStmt, S>();
  private readonly heads = new Map<MirStmt, S>();
  private readonly breaks = new Map<LabelId, S | null>();
  private readonly continues = new Map<LabelId, S | null>();

  constructor(private readonly problem: ForwardProblem<S>) {}

  /** The state after the block. `entry` is not changed. */
  block({ stmts }: MirBlock, entry: S): S | null {
    let state: S | null = entry;
    for (const stmt of stmts) {
      if (state === null) return null;
      this.befores.set(stmt, state);
      const next: S = this.problem.copy(state);
      this.problem.stmt(stmt, next);
      state = this.inside(stmt, next);
    }
    return state;
  }

  private inside(stmt: MirStmt, state: S): S | null {
    switch (stmt.kind) {
      case "let":
      case "assign":
      case "eval":
      case "unwrap":
      case "note":
        return state;
      case "return":
      case "trap":
        return null;
      case "break":
        return this.jump(this.breaks, stmt.label, state);
      case "continue":
        return this.jump(this.continues, stmt.label, state);
      case "if":
        return this.join(this.block(stmt.then, state), stmt.else === null ? state : this.block(stmt.else, state));
      case "match": {
        let out: S | null = stmt.exhaustive ? null : state;
        for (const { body } of stmt.arms) out = this.join(out, this.entered(stmt, body, state));
        return out;
      }
      case "block": {
        if (stmt.label === null) return this.block(stmt.body, state);
        this.breaks.set(stmt.label, null);
        const end = this.block(stmt.body, state);
        return this.join(end, this.breaks.get(stmt.label) ?? null);
      }
      case "loop":
      case "forRange":
      case "forEach":
      case "sortBy":
        return this.loop(stmt, state);
      default:
        return unreachable(stmt, "statement");
    }
  }

  private loop(stmt: Loop, entry: S): S | null {
    const { problem } = this;
    const label = stmt.kind === "sortBy" ? null : stmt.label;
    const head = this.heads.get(stmt) ?? problem.copy(entry);
    this.heads.set(stmt, head);
    problem.join(head, entry);
    for (;;) {
      if (label !== null) {
        this.breaks.set(label, null);
        this.continues.set(label, null);
      }
      const end = this.entered(stmt, stmt.body, head);
      const next = this.join(end, label === null ? null : (this.continues.get(label) ?? null));
      if (next !== null && problem.join(head, next)) continue;
      const left = label === null ? null : (this.breaks.get(label) ?? null);
      return stmt.kind === "loop" ? left : this.join(problem.copy(head), left);
    }
  }

  private entered(stmt: MirStmt, block: MirBlock, state: S): S | null {
    const inner = this.problem.copy(state);
    this.problem.enter?.(stmt, block, inner);
    return this.block(block, inner);
  }

  private jump(targets: Map<LabelId, S | null>, label: LabelId, state: S): null {
    const known = targets.get(label);
    if (known === undefined) return bug(`a jump to the label ${label} is outside its statement`);
    targets.set(label, this.join(known, state));
    return null;
  }

  private join(a: S | null, b: S | null): S | null {
    if (a === null || b === null) return a ?? b;
    const joined = this.problem.copy(a);
    this.problem.join(joined, b);
    return joined;
  }
}

function unknownNode(): never {
  return bug("the node is not part of the body the problem was solved for");
}
