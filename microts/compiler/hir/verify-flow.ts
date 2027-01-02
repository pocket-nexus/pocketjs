// The paths through a function body: whether its end is reached, whether a clause of a
// `switch` enters the next one, and whether a local has a value where it is read.

import { unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { HirAssignExpr, HirExpr, HirFnDef, HirLocalExpr, HirStmt, HirSwitchClause, HirSwitchStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";
import { forEachChildExpr, isLoopStmt } from "./visit.ts";

/** The locals that may have no value at a point of the program; null for a point control does not reach. */
type State = ReadonlySet<LocalId> | null;

interface Branches {
  readonly holds: State;
  readonly fails: State;
}

/** A statement that `break` or `continue` leaves, with the states at those jumps. */
interface Frame {
  readonly kind: "loop" | "switch" | "block";
  readonly labels: readonly string[];
  breaks: State;
  continues: State;
}

interface FlowEvents {
  /** Whether a local without an initialiser has no value, and not an absent one. */
  isUnset(local: LocalId): boolean;
  /** `expr` reads a local on a path that gave it no value. */
  onUnset(expr: HirLocalExpr): void;
  onClause(stmt: HirSwitchStmt, clause: HirSwitchClause, completes: boolean): void;
  /** No path leads to the statement or the expression. */
  onUnreached(code: HirStmt | HirExpr): void;
}

const SILENT: FlowEvents = { isUnset: () => false, onUnset: () => {}, onClause: () => {}, onUnreached: () => {} };
const NONE: State = new Set();

/**
 * Whether control can reach the end of a list of statements, as a `switch` clause and a
 * function body ask. The paths are those of the structure: a condition is taken to go both
 * ways unless it is built from `true` and `false`, a `switch` that is `exhaustive` takes one
 * of its clauses, and an expression of type `never` does not complete. A `break` or
 * `continue` whose target is outside the list leaves it.
 */
export function completesNormally(types: TypeInterner, stmts: readonly HirStmt[]): boolean {
  return new Flow(types, SILENT).stmts(stmts, NONE) !== null;
}

/** The statements and expressions no path of `completesNormally` leads to, at every depth of the list. */
export function unreachedCode(types: TypeInterner, stmts: readonly HirStmt[]): ReadonlySet<HirStmt | HirExpr> {
  const found = new Set<HirStmt | HirExpr>();
  new Flow(types, { ...SILENT, onUnreached: (code) => void found.add(code) }).stmts(stmts, NONE);
  return found;
}

/**
 * The one result of a condition for which `completesNormally` takes it to go one way. Null
 * when both are possible, and for a condition whose evaluation does not complete.
 */
export function decidedCondition(types: TypeInterner, cond: HirExpr): boolean | null {
  const { holds, fails } = new Flow(types, SILENT).test(cond, NONE);
  return (holds === null) === (fails === null) ? null : holds !== null;
}

/** Checks the paths of a function whose nodes form a tree. */
export function verifyFlow(cx: VerifyContext, fn: HirFnDef): void {
  const { types } = cx;
  const flow = new Flow(types, {
    ...SILENT,
    isUnset(id) {
      const local = cx.localAt(id);
      return local !== null && cx.isSound(local.ty) && cx.q.optionInner(local.ty) === null && local.ty !== types.unit;
    },
    onUnset: (expr) => cx.expr(expr, "local-unset", false, `${cx.localAt(expr.local)?.name ?? expr.local} has a value on every path to the read`),
    onClause(stmt, clause, completes) {
      // The last clause has no next one that its flag could speak of.
      if (clause === stmt.clauses[stmt.clauses.length - 1]) return;
      const law = completes ? "a clause whose body can complete falls through" : "the body of a clause that falls through can complete";
      cx.stmt(stmt, "switch-fallthrough", clause.fallsThrough === completes, law);
    },
  });
  const end = flow.stmts(fn.body.stmts, NONE);
  // These two are reported for their form.
  if (fn.role === "thunk" || fn.role === "module-init") return;
  if (cx.isSound(fn.ret)) cx.def(fn, "return-missing", end === null || fn.ret === types.unit, "every path of a function with a result ends in a return", fn.ret);
}

class Flow {
  private readonly frames: Frame[] = [];

  constructor(
    private readonly types: TypeInterner,
    private readonly events: FlowEvents,
  ) {}

  stmts(stmts: readonly HirStmt[], state: State): State {
    return stmts.reduce<State>((at, stmt) => this.stmt(stmt, at), state);
  }

  private stmt(stmt: HirStmt, state: State, labels: readonly string[] = []): State {
    if (state === null) this.events.onUnreached(stmt);
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null) return without(this.expr(stmt.init, state), stmt.local);
        return this.events.isUnset(stmt.local) ? withLocals(state, [stmt.local]) : state;
      case "globalInit":
        return this.expr(stmt.value, state);
      case "expr":
        return this.expr(stmt.expr, state);
      case "if": {
        const { holds, fails } = this.test(stmt.cond, state);
        const then = this.stmts(stmt.then.stmts, holds);
        return join(then, stmt.else === null ? fails : this.stmts(stmt.else.stmts, fails));
      }
      case "while": {
        const { holds, fails } = this.test(stmt.cond, state);
        const { breaks } = this.within("loop", labels, () => this.stmts(stmt.body.stmts, holds));
        return join(fails, breaks);
      }
      case "doWhile": {
        const { end, breaks, continues } = this.within("loop", labels, () => this.stmts(stmt.body.stmts, state));
        return join(this.test(stmt.cond, join(end, continues)).fails, breaks);
      }
      case "for": {
        const start = this.stmts(stmt.init, state);
        const { holds, fails } = stmt.cond === null ? { holds: start, fails: null } : this.test(stmt.cond, start);
        const { end, breaks, continues } = this.within("loop", labels, () => this.stmts(stmt.body.stmts, holds));
        if (stmt.step !== null) this.expr(stmt.step, join(end, continues));
        return join(fails, breaks);
      }
      case "forOf": {
        const start = this.expr(stmt.iterable, state);
        const { breaks } = this.within("loop", labels, () => this.stmts(stmt.body.stmts, start));
        return join(start, breaks);
      }
      case "switch":
        return this.switchStmt(stmt, state, labels);
      case "break":
      case "continue":
        this.jump(stmt.kind, stmt.label, state);
        return null;
      case "return":
        if (stmt.value !== null) this.expr(stmt.value, state);
        return null;
      case "throw":
        this.expr(stmt.value, state);
        return null;
      case "block":
        return this.stmts(stmt.block.stmts, state);
      case "labeled": {
        const names = [...labels, stmt.label];
        // The frame of a loop has its labels, since `continue` may name them.
        if (stmt.body.kind === "labeled" || isLoopStmt(stmt.body)) return this.stmt(stmt.body, state, names);
        const { end, breaks } = this.within("block", names, () => this.stmt(stmt.body, state));
        return join(end, breaks);
      }
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private switchStmt(stmt: HirSwitchStmt, state: State, labels: readonly string[]): State {
    let entry = this.expr(stmt.scrutinee, state);
    for (const { tests } of stmt.clauses) for (const test of tests) entry = this.expr(test, entry);
    // The clauses are one scope: a clause may refer to a variable of one that was skipped.
    const declared = stmt.clauses.flatMap(({ body }) => body.stmts).flatMap((child) => (child.kind === "let" ? [child.local] : []));
    const start = withLocals(entry, declared.filter((local) => this.events.isUnset(local)));
    const { end, breaks } = this.within("switch", labels, () => {
      let previous: State = null;
      for (const clause of stmt.clauses) {
        previous = this.stmts(clause.body.stmts, join(start, previous));
        if (start !== null) this.events.onClause(stmt, clause, previous !== null);
      }
      return previous;
    });
    const covers = stmt.exhaustive || stmt.clauses.some((clause) => clause.isDefault);
    return join(join(end, breaks), covers && stmt.clauses.length > 0 ? null : entry);
  }

  private within(kind: Frame["kind"], labels: readonly string[], body: () => State): { readonly end: State; readonly breaks: State; readonly continues: State } {
    const frame: Frame = { kind, labels, breaks: null, continues: null };
    this.frames.push(frame);
    const end = body();
    this.frames.pop();
    return { end, breaks: frame.breaks, continues: frame.continues };
  }

  /** A jump without a target in the function is an issue of its own. */
  private jump(kind: "break" | "continue", label: string | null, state: State): void {
    const target = this.frames.findLast((frame) => {
      if (label !== null) return frame.labels.includes(label);
      return frame.kind === "loop" || (kind === "break" && frame.kind === "switch");
    });
    if (target === undefined) return;
    if (kind === "break") target.breaks = join(target.breaks, state);
    else target.continues = join(target.continues, state);
  }

  /** The state after an expression. */
  private expr(expr: HirExpr, state: State): State {
    if (state === null) this.events.onUnreached(expr);
    const after = this.parts(expr, state);
    return expr.ty === this.types.never ? null : after;
  }

  private parts(expr: HirExpr, state: State): State {
    switch (expr.kind) {
      case "local":
        if (state?.has(expr.local) === true) this.events.onUnset(expr);
        return state;
      case "cond": {
        const { holds, fails } = this.test(expr.cond, state);
        return join(this.expr(expr.then, holds), this.expr(expr.else, fails));
      }
      case "logical": {
        if (expr.op === "coalesce") return this.maybe(expr.left, expr.right, state);
        const { holds, fails } = this.test(expr, state);
        return join(holds, fails);
      }
      case "optChain":
        return this.maybe(expr.base, expr.body, state);
      case "assign":
        return this.assign(expr, state);
      case "seq":
        return this.expr(expr.value, this.stmts(expr.stmts, state));
      default: {
        // The parts of any other expression are evaluated once each, in order. The body of a
        // lambda is not among them.
        let at = state;
        forEachChildExpr(expr, (child) => {
          at = this.expr(child, at);
        });
        return at;
      }
    }
  }

  /** `second` is evaluated or skipped after `first`. */
  private maybe(first: HirExpr, second: HirExpr, state: State): State {
    const after = this.expr(first, state);
    return join(after, this.expr(second, after));
  }

  private assign({ place, op, value }: HirAssignExpr, state: State): State {
    if (op === "and" || op === "or" || op === "coalesce") return this.maybe(place, value, state);
    const target = op === "set" ? bareLocal(place) : null;
    if (target === null) return this.expr(value, this.expr(place, state));
    return without(this.expr(value, state), target.local);
  }

  /** The states in which a condition holds and does not hold. */
  test(expr: HirExpr, state: State): Branches {
    if (state === null) this.events.onUnreached(expr);
    if (expr.kind === "literal" && expr.value.kind === "bool") return expr.value.value ? { holds: state, fails: null } : { holds: null, fails: state };
    if (expr.kind === "unary" && expr.op === "not") {
      const { holds, fails } = this.test(expr.operand, state);
      return { holds: fails, fails: holds };
    }
    if (expr.kind === "logical" && expr.op !== "coalesce") {
      const left = this.test(expr.left, state);
      const right = this.test(expr.right, expr.op === "and" ? left.holds : left.fails);
      if (expr.op === "and") return { holds: right.holds, fails: join(left.fails, right.fails) };
      return { holds: join(left.holds, right.holds), fails: right.fails };
    }
    const after = this.expr(expr, state);
    return { holds: after, fails: after };
  }
}

/** The local that an assignment to `place` replaces; null for a place below a local or elsewhere. */
function bareLocal(place: HirExpr): HirLocalExpr | null {
  if (place.kind === "narrow") return bareLocal(place.value);
  return place.kind === "local" ? place : null;
}

function join(a: State, b: State): State {
  if (a === null || a === b) return b;
  if (b === null || b.size === 0) return a;
  return a.size === 0 ? b : new Set([...a, ...b]);
}

function withLocals(state: State, locals: readonly LocalId[]): State {
  return state === null || locals.length === 0 ? state : new Set([...state, ...locals]);
}

function without(state: State, local: LocalId): State {
  if (state?.has(local) !== true) return state;
  const rest = new Set(state);
  rest.delete(local);
  return rest;
}
