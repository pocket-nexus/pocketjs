// Block scopes: a local is referred to after its declaration, inside the block that
// declares it.

import { unreachable } from "../support/assert.ts";
import type { DefId, LocalId } from "../support/ids.ts";
import type { HirExpr, HirFnDef, HirLocal, HirProgram, HirStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-context.ts";
import { forEachChildExpr, forEachSfcDefault, forEachSfcExpose, walkFn } from "./visit.ts";

/** For each function the locals of other functions that running it may read or write. */
export type Captures = ReadonlyMap<DefId, ReadonlySet<LocalId>>;

/**
 * The captures of every function, with those of the functions its body creates. Requires
 * bodies that are trees.
 */
export function collectCaptures(program: HirProgram): Captures {
  const captures = new Map<DefId, Set<LocalId>>();
  /** The functions whose body creates each function. */
  const creators = new Map<DefId, Set<DefId>>();
  const added: { readonly fn: DefId; readonly local: LocalId }[] = [];
  const add = (fn: DefId, local: LocalId): void => {
    const own = captures.get(fn);
    if (own === undefined || own.has(local) || !isCapture(program, fn, local)) return;
    own.add(local);
    added.push({ fn, local });
  };
  for (const def of program.defs) {
    if (def.kind !== "fn") continue;
    captures.set(def.id, new Set());
    walkFn(def, {
      enterExpr: (expr) => {
        if (expr.kind === "local") add(def.id, expr.local);
        else if (expr.kind === "lambda") creators.set(expr.def, (creators.get(expr.def) ?? new Set()).add(def.id));
      },
    });
  }
  // The loop visits what it adds: each capture of each function is passed on once.
  for (const { fn, local } of added) for (const creator of creators.get(fn) ?? []) add(creator, local);
  return captures;
}

function isCapture({ locals }: HirProgram, fn: DefId, local: LocalId): boolean {
  return locals.has(local) && locals.get(local).owner !== fn;
}

interface Scope {
  /** Every local the block declares: a function may refer to one before its declaration runs. */
  readonly all: ReadonlySet<LocalId>;
  readonly declared: Set<LocalId>;
}

/**
 * Checks the references of a function whose nodes form a tree. A local outside `declared`,
 * the locals with a declaration, is not checked.
 */
export function verifyScopes(cx: VerifyContext, captures: Captures, declared: ReadonlySet<LocalId>, fn: HirFnDef): void {
  new Scopes(cx, captures, declared, fn.id).fn(fn);
}

class Scopes {
  private readonly open: Scope[] = [];

  constructor(
    private readonly cx: VerifyContext,
    private readonly captures: Captures,
    private readonly declared: ReadonlySet<LocalId>,
    private readonly id: DefId,
  ) {}

  fn({ params, body, vue }: HirFnDef): void {
    this.within(params.map((param) => param.local), () => {
      for (const { local } of params) this.declare(local);
      if (vue !== null) forEachSfcDefault(vue, (expr) => this.expr(expr));
      this.block(body.stmts, () => {
        if (vue !== null) forEachSfcExpose(vue, (expr) => this.expr(expr));
      });
    });
  }

  private within(all: readonly LocalId[], body: () => void): void {
    this.open.push({ all: new Set(all), declared: new Set() });
    body();
    this.open.pop();
  }

  private declare(local: LocalId): void {
    this.open[this.open.length - 1]?.declared.add(local);
  }

  /** `rest` runs while the block is open. */
  private block(stmts: readonly HirStmt[], rest: () => void = () => {}): void {
    this.within(declaredBy(stmts), () => {
      for (const stmt of stmts) this.stmt(stmt);
      rest();
    });
  }

  private stmt(stmt: HirStmt): void {
    switch (stmt.kind) {
      case "let":
        if (stmt.init !== null) this.expr(stmt.init);
        return this.declare(stmt.local);
      case "globalInit":
      case "throw":
        return this.expr(stmt.value);
      case "expr":
        return this.expr(stmt.expr);
      case "if":
        this.expr(stmt.cond);
        this.block(stmt.then.stmts);
        return stmt.else === null ? undefined : this.block(stmt.else.stmts);
      case "while":
        this.expr(stmt.cond);
        return this.block(stmt.body.stmts);
      case "doWhile":
        this.block(stmt.body.stmts);
        return this.expr(stmt.cond);
      case "for":
        return this.block(stmt.init, () => {
          if (stmt.cond !== null) this.expr(stmt.cond);
          this.block(stmt.body.stmts);
          if (stmt.step !== null) this.expr(stmt.step);
        });
      case "forOf":
        this.expr(stmt.iterable);
        return this.within([stmt.binder], () => {
          this.declare(stmt.binder);
          this.block(stmt.body.stmts);
        });
      case "switch":
        this.expr(stmt.scrutinee);
        for (const { tests } of stmt.clauses) for (const test of tests) this.expr(test);
        // The frontend rejects a variable of one clause that another uses, so each is a scope of its own.
        for (const { body } of stmt.clauses) this.block(body.stmts);
        return;
      case "break":
      case "continue":
        return;
      case "return":
        return stmt.value === null ? undefined : this.expr(stmt.value);
      case "block":
        return this.block(stmt.block.stmts);
      case "labeled":
        return this.stmt(stmt.body);
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private own(id: LocalId): HirLocal | null {
    const local = this.declared.has(id) ? this.cx.localAt(id) : null;
    return local?.owner === this.id ? local : null;
  }

  private expr(expr: HirExpr): void {
    const { cx } = this;
    switch (expr.kind) {
      case "local": {
        // A local of a function around this one is checked where that function creates this one.
        const local = this.own(expr.local);
        if (local === null) return;
        return cx.expr(expr, "local-scope", this.open.some((scope) => scope.declared.has(expr.local)), `${local.name} is declared before the reference, in a block around it`);
      }
      case "lambda":
        for (const id of this.captures.get(expr.def) ?? []) {
          const local = this.own(id);
          if (local === null) continue;
          cx.expr(expr, "local-scope", this.open.some((scope) => scope.all.has(id)), `${local.name}, which the function captures, is declared in a block around the reference`);
        }
        return;
      case "optChain":
        this.expr(expr.base);
        return this.within([expr.binder], () => {
          this.declare(expr.binder);
          this.expr(expr.body);
        });
      case "seq":
        return this.block(expr.stmts, () => this.expr(expr.value));
      default:
        // No other expression declares a local.
        return forEachChildExpr(expr, (child) => this.expr(child));
    }
  }
}

function declaredBy(stmts: readonly HirStmt[]): LocalId[] {
  return stmts.flatMap((stmt) => (stmt.kind === "let" ? [stmt.local] : []));
}
