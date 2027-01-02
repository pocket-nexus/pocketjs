// The control flow of one function body, as fine as its expressions: which evaluations can
// follow which. It answers the question "can this happen after the closure exists"; the
// order it uses is described in closure-facts.ts.

import type { HirBlock, HirExpr, HirFnDef, HirForStmt, HirStmt, HirSwitchStmt } from "../hir/nodes.ts";
import { forEachChildExpr, seqStmts } from "../hir/visit.ts";
import { assert, unreachable } from "../support/assert.ts";
import { BitSet } from "../support/bitset.ts";
import type { ExprId, LocalId } from "../support/ids.ts";

/** A moment in the execution of the body: the evaluation of an expression, the entry of a block, a join. */
export type Point = number;

export class ControlFlow {
  private readonly next: Point[][] = [];
  private readonly exprs = new Map<ExprId, Point>();
  private readonly inits = new Map<LocalId, Point>();
  private readonly births = new Map<LocalId, Point[]>();
  private readonly targets: JumpTarget[] = [];
  /** The point whose successor is under construction. After a jump it is a point without predecessors. */
  private at: Point = this.detached();

  constructor(fn: HirFnDef) {
    this.block(fn.body);
  }

  /**
   * The moment the value of an expression exists. An assignment writes at its point. Null
   * for an expression in the macro declarations of a component, which has no position in the
   * body.
   */
  ofExpr(expr: ExprId): Point | null {
    return this.exprs.get(expr) ?? null;
  }

  /** The moment a `let` has initialised its local. */
  ofInit(local: LocalId): Point {
    const point = this.inits.get(local);
    assert(point !== undefined, `local ${local} has no declaration in the body`);
    return point;
  }

  /** The points that can follow the given ones, by at least one step, while the variable stays the same one. */
  after(from: Iterable<Point>, variable: LocalId | null): BitSet<Point> {
    const fresh = variable === null ? [] : this.birthsOf(variable);
    const seen = new BitSet<Point>(this.next.length);
    const pending = [...from];
    for (let point = pending.pop(); point !== undefined; point = pending.pop()) {
      for (const next of this.next[point] ?? []) if (!fresh.includes(next) && seen.set(next)) pending.push(next);
    }
    return seen;
  }

  /** Whether one activation of the function can create the variable more than once. */
  isRecreated(variable: LocalId): boolean {
    const births = this.birthsOf(variable);
    const later = this.after(births, null);
    return births.some((point) => later.has(point));
  }

  /** Where the body creates the variable; a parameter is created before the body. */
  private birthsOf(variable: LocalId): readonly Point[] {
    return this.births.get(variable) ?? [];
  }

  // Construction

  private detached(): Point {
    return this.next.push([]) - 1;
  }

  private edge(from: Point, to: Point): void {
    this.next[from]?.push(to);
  }

  private advance(): Point {
    return this.goTo(this.detached());
  }

  private goTo(point: Point): Point {
    this.edge(this.at, point);
    this.at = point;
    return point;
  }

  /** Continues after a jump: nothing leads here. */
  private cut(): void {
    this.at = this.detached();
  }

  /** A point at which the locals come into being. */
  private create(locals: readonly LocalId[]): void {
    const point = this.advance();
    for (const local of locals) {
      const known = this.births.get(local);
      if (known === undefined) this.births.set(local, [point]);
      else known.push(point);
    }
  }

  private block(block: HirBlock): void {
    this.create(declared(block.stmts));
    block.stmts.forEach((stmt) => this.stmt(stmt, []));
  }

  /** `labels` are those directly before the statement. */
  private stmt(stmt: HirStmt, labels: readonly string[]): void {
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null) this.expr(stmt.init);
        this.inits.set(stmt.local, this.advance());
        return;
      case "globalInit":
      case "throw":
        this.expr(stmt.value);
        if (stmt.kind === "throw") this.cut();
        return;
      case "expr":
        return this.expr(stmt.expr);
      case "return":
        if (stmt.value !== null) this.expr(stmt.value);
        return this.cut();
      case "if": {
        this.expr(stmt.cond);
        const test = this.at;
        this.block(stmt.then);
        return this.alternative(test, () => {
          if (stmt.else !== null) this.block(stmt.else);
        });
      }
      case "while": {
        const head = this.advance();
        this.expr(stmt.cond);
        const test = this.at;
        return this.breakable(labels, head, (end) => {
          this.edge(test, end);
          this.block(stmt.body);
          this.edge(this.at, head);
          this.cut();
        });
      }
      case "doWhile": {
        const head = this.advance();
        const test = this.detached();
        return this.breakable(labels, test, () => {
          this.block(stmt.body);
          this.goTo(test);
          this.expr(stmt.cond);
          this.edge(this.at, head);
        });
      }
      case "for":
        return this.forStmt(stmt, labels);
      case "forOf": {
        this.expr(stmt.iterable);
        const head = this.advance();
        return this.breakable(labels, head, (end) => {
          this.edge(head, end);
          this.create([stmt.binder]);
          this.block(stmt.body);
          this.edge(this.at, head);
          this.cut();
        });
      }
      case "switch":
        return this.switchStmt(stmt, labels);
      case "break":
      case "continue":
        this.jump(stmt.kind, stmt.label);
        return this.cut();
      case "block":
        return labels.length === 0 ? this.block(stmt.block) : this.labelled(labels, () => this.block(stmt.block));
      case "labeled": {
        const all = [...labels, stmt.label];
        const { body } = stmt;
        if (body.kind === "if" || body.kind === "expr") return this.labelled(all, () => this.stmt(body, []));
        return this.stmt(body, all);
      }
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private forStmt(stmt: HirForStmt, labels: readonly string[]): void {
    const variables = declared(stmt.init);
    this.create(variables);
    stmt.init.forEach((init) => this.stmt(init, []));
    this.create(variables);
    const head = this.advance();
    if (stmt.cond !== null) this.expr(stmt.cond);
    const test = this.at;
    const step = this.detached();
    this.breakable(labels, step, (end) => {
      if (stmt.cond !== null) this.edge(test, end);
      this.block(stmt.body);
      this.goTo(step);
      this.create(variables);
      if (stmt.step !== null) this.expr(stmt.step);
      this.edge(this.at, head);
      this.cut();
    });
  }

  /** The labels are tested in source order; a `default` is taken after all of them failed. The clauses are one scope. */
  private switchStmt(stmt: HirSwitchStmt, labels: readonly string[]): void {
    this.expr(stmt.scrutinee);
    this.create(stmt.clauses.flatMap((clause) => declared(clause.body.stmts)));
    const bodies = stmt.clauses.map(() => this.detached());
    stmt.clauses.forEach((clause, i) => {
      for (const test of clause.tests) {
        this.expr(test);
        this.edge(this.at, bodies[i] ?? this.at);
      }
    });
    const failed = this.at;
    const fallback = bodies[stmt.clauses.findIndex((clause) => clause.isDefault)];
    this.breakable(labels, null, (end) => {
      this.edge(failed, fallback ?? end);
      this.cut();
      stmt.clauses.forEach((clause, i) => {
        this.goTo(bodies[i] ?? end);
        clause.body.stmts.forEach((inner) => this.stmt(inner, []));
        if (clause.fallsThrough) return;
        this.edge(this.at, end);
        this.cut();
      });
    });
  }

  /** A statement `break` leaves; `body` gets the point after it. The labels name it for `break`, and for `continue` when it is a loop. */
  private breakable(labels: readonly string[], next: Point | null, body: (end: Point) => void): void {
    const end = this.detached();
    this.targets.push({ labels, end, next, unlabelled: true });
    body(end);
    this.targets.pop();
    this.goTo(end);
  }

  private labelled(labels: readonly string[], body: () => void): void {
    const end = this.detached();
    this.targets.push({ labels, end, next: null, unlabelled: false });
    body();
    this.targets.pop();
    this.goTo(end);
  }

  private jump(kind: "break" | "continue", label: string | null): void {
    const target = this.targets.findLast((t) => (kind === "break" || t.next !== null) && (label === null ? t.unlabelled : t.labels.includes(label)));
    const to = kind === "break" ? target?.end : target?.next;
    assert(to !== undefined && to !== null, `"${kind}" has no target`);
    this.edge(this.at, to);
  }

  /** Joins the current path with the one `other` makes from `from`. */
  private alternative(from: Point, other: () => void): void {
    const taken = this.at;
    this.at = from;
    other();
    const join = this.advance();
    this.edge(taken, join);
  }

  private skip(): void {}

  private expr(expr: HirExpr): void {
    const seq = seqStmts(expr);
    if (seq.length > 0) {
      this.create(declared(seq));
      seq.forEach((stmt) => this.stmt(stmt, []));
    }
    switch (expr.kind) {
      case "cond": {
        this.expr(expr.cond);
        const test = this.at;
        this.expr(expr.then);
        this.alternative(test, () => this.expr(expr.else));
        break;
      }
      case "logical": {
        this.expr(expr.left);
        const test = this.at;
        this.expr(expr.right);
        this.alternative(test, this.skip);
        break;
      }
      case "optChain": {
        this.expr(expr.base);
        const test = this.at;
        this.create([expr.binder]);
        this.expr(expr.body);
        this.alternative(test, this.skip);
        break;
      }
      case "assign": {
        this.expr(expr.place);
        const test = this.at;
        this.expr(expr.value);
        this.exprs.set(expr.id, this.advance());
        // `&&=`, `||=` and `??=` may evaluate and write nothing.
        if (expr.op === "and" || expr.op === "or" || expr.op === "coalesce") this.alternative(test, this.skip);
        return;
      }
      default:
        // Core expressions evaluate every operand, in order. A dialect operation runs its
        // alternatives through lambdas; its own operands are evaluated in place.
        forEachChildExpr(expr, (child) => this.expr(child));
    }
    this.exprs.set(expr.id, this.advance());
  }
}

interface JumpTarget {
  readonly labels: readonly string[];
  readonly end: Point;
  /** Where `continue` goes; null for a statement that is not a loop. */
  readonly next: Point | null;
  readonly unlabelled: boolean;
}

/** The locals the statements declare themselves, without those of nested blocks. */
function declared(stmts: readonly HirStmt[]): readonly LocalId[] {
  return stmts.flatMap((stmt) => (stmt.kind === "let" ? [stmt.local] : []));
}
