// The walk over the functions: scoping, control flow and the typing of statements. The
// typing of each expression is in `verify-expr.ts` and the files of the dialects.

import { unreachable } from "../support/assert.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { HirExpr, HirFnDef, HirForStmt, HirGlobalInitStmt, HirLocalOrigin, HirReturnStmt, HirStmt, HirSwitchStmt } from "./nodes.ts";
import { verifyOp } from "./verify-ops.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { verifyCoreExpr } from "./verify-expr.ts";
import { isCoreExpr } from "./nodes.ts";
import type { HirIssueSubject } from "./verify-rules.ts";
import { verifySwitch } from "./verify-switch.ts";
import { forEachChildExpr, forEachChildStmt, forEachSfcExpr, forEachStmtExpr, seqStmts } from "./visit.ts";

type ControlFrame =
  | { readonly kind: "loop" }
  | { readonly kind: "switch" }
  /** `loop`: the labelled statement is a loop, so `continue` may name the label. */
  | { readonly kind: "label"; readonly label: string; readonly loop: boolean };

/** What the functions of a program have in common. */
interface ProgramState {
  readonly exprIds: Set<ExprId>;
  readonly declared: Set<LocalId>;
  /** The first reference to each local. */
  readonly referenced: Map<LocalId, HirExpr>;
  readonly initialised: Set<DefId>;
}

export function verifyBodies(cx: VerifyContext): void {
  const state: ProgramState = { exprIds: new Set(), declared: new Set(), referenced: new Map(), initialised: new Set() };
  for (const def of cx.program.defs) if (def.kind === "fn") new BodyVerifier(cx, state, cx.scopeOf(def)).fn(def);
  // With a reported error the frontend may have dropped the declaration.
  if (cx.options.allowErrors === true) return;
  for (const [id, expr] of state.referenced) {
    if (!state.declared.has(id)) cx.expr(expr, "declare-missing", false, `local ${cx.localAt(id)?.name ?? id} is declared by a statement, a binder or a parameter`);
  }
  for (const def of cx.program.defs) {
    if (def.kind === "global") cx.def(def, "global-init-once", state.initialised.has(def.id), "the module's init function initialises the binding");
  }
}

class BodyVerifier {
  private readonly control: ControlFrame[] = [];

  constructor(
    private readonly cx: VerifyContext,
    private readonly state: ProgramState,
    private readonly scope: FnScope,
  ) {}

  fn(fn: HirFnDef): void {
    for (const { local, span } of fn.params) this.declare(local, ["param", "binder"], { kind: "def", def: fn.id }, span);
    if (fn.vue !== null) forEachSfcExpr(fn.vue, (expr) => this.expr(expr));
    for (const stmt of fn.body.stmts) this.stmt(stmt);
  }

  // Statements

  private stmt(stmt: HirStmt): void {
    forEachStmtExpr(stmt, (expr) => this.expr(expr));
    const frame = frameOf(stmt);
    if (frame !== null) this.control.push(frame);
    if (stmt.kind === "forOf") this.declare(stmt.binder, ["binder", "temp"], { kind: "stmt", stmt }, stmt.span);
    forEachChildStmt(stmt, (child) => this.stmt(child));
    if (frame !== null) this.control.pop();
    this.rules(stmt);
  }

  private rules(stmt: HirStmt): void {
    const { cx } = this;
    switch (stmt.kind) {
      case "let": {
        this.declare(stmt.local, ["let", "loop", "temp"], { kind: "stmt", stmt }, stmt.span);
        const local = cx.localAt(stmt.local);
        if (stmt.init === null || local === null || !this.sound(stmt.init) || !cx.isSound(local.ty)) return;
        return cx.stmt(stmt, "let-type", stmt.init.ty === local.ty, `the initialiser has the type ${cx.tyText(local.ty)} of ${local.name}`, stmt.init.ty);
      }
      case "globalInit":
        return this.globalInit(stmt);
      case "if":
      case "while":
      case "doWhile":
        return this.condition(stmt, stmt.cond);
      case "for":
        if (stmt.cond !== null) this.condition(stmt, stmt.cond);
        return this.forInit(stmt);
      case "forOf": {
        const binder = cx.localAt(stmt.binder);
        if (!this.sound(stmt.iterable) || binder === null || !cx.isSound(binder.ty)) return;
        const elem = cx.q.element(stmt.iterable.ty);
        if (elem === null) return cx.stmt(stmt, "for-of", false, "the iterable is an array", stmt.iterable.ty);
        return cx.stmt(stmt, "for-of", binder.ty === elem, `the variable has the element type ${cx.tyText(elem)}`, binder.ty);
      }
      case "switch":
        return this.switchStmt(stmt);
      case "break": {
        const { label } = stmt;
        const found = this.control.some((f) => (label === null ? f.kind !== "label" : f.kind === "label" && f.label === label));
        return cx.stmt(stmt, "break-target", found, label === null ? "a break is in a loop or a switch" : `a statement around the break has the label ${label}`);
      }
      case "continue": {
        const { label } = stmt;
        const found = this.control.some((f) => (label === null ? f.kind === "loop" : f.kind === "label" && f.label === label && f.loop));
        return cx.stmt(stmt, "continue-target", found, label === null ? "a continue is in a loop" : `a loop around the continue has the label ${label}`);
      }
      case "return":
        return this.returnStmt(stmt);
      case "throw":
        if (this.sound(stmt.value)) cx.stmt(stmt, "throw-value", cx.q.isDisplayable(stmt.value.ty), "the value has a text form", stmt.value.ty);
        return;
      case "expr":
      case "block":
      case "labeled":
        return;
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private condition(stmt: HirStmt, cond: HirExpr): void {
    if (this.sound(cond)) this.cx.stmt(stmt, "condition", cond.ty === this.cx.types.bool, "the condition is a bool", cond.ty);
  }

  private forInit(stmt: HirForStmt): void {
    for (const init of stmt.init) {
      const origin = init.kind === "let" ? this.cx.localAt(init.local)?.origin : null;
      const fits = init.kind === "expr" || origin === "loop" || origin === "temp" || origin === undefined;
      this.cx.stmt(init, "for-init", fits, "the header of a for holds expressions and declarations of loop variables");
    }
  }

  private globalInit(stmt: HirGlobalInitStmt): void {
    const { cx, scope } = this;
    const def = cx.defAt(stmt.def);
    if (def === null) return cx.stmt(stmt, "dangling-id", false, `definition ${stmt.def} exists`);
    if (def.kind !== "global") return cx.stmt(stmt, "global-init-place", false, `${def.name} is a module-level binding of a source module`);
    const inPlace = scope.fn.role === "module-init" && scope.fn.module === def.module;
    cx.stmt(stmt, "global-init-place", inPlace, `${def.name} is initialised in the init function of its module`);
    cx.stmt(stmt, "global-init-once", !this.state.initialised.has(def.id), `${def.name} is initialised once`);
    this.state.initialised.add(def.id);
    if (!this.sound(stmt.value) || !cx.isSound(def.ty)) return;
    cx.stmt(stmt, "global-init-type", stmt.value.ty === def.ty, `the value has the type ${cx.tyText(def.ty)} of ${def.name}`, stmt.value.ty);
  }

  private switchStmt(stmt: HirSwitchStmt): void {
    const sound = this.sound(stmt.scrutinee) && stmt.clauses.every((clause) => clause.tests.every((test) => this.sound(test)));
    if (sound) verifySwitch(this.cx, stmt);
  }

  private returnStmt(stmt: HirReturnStmt): void {
    const { cx } = this;
    const { ret } = this.scope.fn;
    if (!cx.isSound(ret)) return;
    if (stmt.value === null) return cx.stmt(stmt, "return-type", ret === cx.types.unit, "a return without a value is in a function that yields nothing", ret);
    if (this.sound(stmt.value)) cx.stmt(stmt, "return-type", stmt.value.ty === ret, `the value has the result type ${cx.tyText(ret)}`, stmt.value.ty);
  }

  // Declarations

  private declare(id: LocalId, origins: readonly HirLocalOrigin[], subject: HirIssueSubject, span: Span): void {
    const { cx } = this;
    const local = cx.localAt(id);
    if (local === null) return cx.report("dangling-id", subject, span, `the declared local ${id} does not exist`);
    if (local.owner !== this.scope.fn.id) cx.report("declare-owner", subject, span, `${local.name} is declared in ${this.scope.fn.name}, which does not own it`);
    // A parameter of the wrong origin is reported with the signature.
    else if (subject.kind !== "def" && !origins.includes(local.origin)) {
      cx.report("declare-owner", subject, span, `${local.name} has the origin "${local.origin}", not ${origins.map((o) => `"${o}"`).join(" or ")}`);
    }
    if (this.state.declared.has(id)) cx.report("declare-once", subject, span, `${local.name} is declared again`);
    this.state.declared.add(id);
  }

  // Expressions

  /** `written`: the expression is the target of an assignment or of a two-way binding. */
  private expr(expr: HirExpr, written = false): void {
    const { cx, state, scope } = this;
    const fresh = expr.id < cx.program.exprCount && !state.exprIds.has(expr.id);
    cx.expr(expr, "expr-id", fresh, `the id ${expr.id} is below ${cx.program.exprCount} and belongs to one node`);
    state.exprIds.add(expr.id);

    if (expr.kind === "error") return cx.expr(expr, "error-node", cx.options.allowErrors === true, "a rejected construct has a diagnostic");
    const usable = cx.usable(expr.ty, scope.enclosing, { kind: "expr", expr }, expr.span);

    if (expr.kind === "local" && !state.referenced.has(expr.local) && cx.localAt(expr.local) !== null) state.referenced.set(expr.local, expr);
    if (expr.kind === "await") cx.expr(expr, "await-async", scope.fn.async, "an await is in an async function");
    for (const id of bindersOf(expr)) this.declare(id, ["binder", "temp"], { kind: "expr", expr }, expr.span);

    for (const stmt of seqStmts(expr)) this.stmt(stmt);
    let sound = usable;
    forEachChildExpr(expr, (child) => {
      this.expr(child, isWritten(expr, child));
      sound &&= this.sound(child);
    });
    if (!isCoreExpr(expr)) verifyOp(cx, scope, expr, sound);
    else if (sound) verifyCoreExpr(cx, scope, expr, written);
  }

  private sound(expr: HirExpr): boolean {
    return this.cx.isSound(expr.ty);
  }
}

/** The locals an expression declares. */
function bindersOf(expr: HirExpr): readonly LocalId[] {
  switch (expr.kind) {
    case "optChain":
      return [expr.binder];
    case "vue.for":
      return [expr.value, expr.index].filter((id) => id !== null);
    default:
      return [];
  }
}

function isWritten(parent: HirExpr, child: HirExpr): boolean {
  if (parent.kind === "assign") return parent.place === child;
  return parent.kind === "vue.component" && parent.models.some((model) => model.target === child);
}

function frameOf(stmt: HirStmt): ControlFrame | null {
  switch (stmt.kind) {
    case "while":
    case "doWhile":
    case "for":
    case "forOf":
      return { kind: "loop" };
    case "switch":
      return { kind: "switch" };
    case "labeled":
      return { kind: "label", label: stmt.label, loop: isLoop(stmt.body) };
    default:
      return null;
  }
}

/** A loop may have several labels. */
function isLoop(stmt: HirStmt): boolean {
  return stmt.kind === "labeled" ? isLoop(stmt.body) : frameOf(stmt)?.kind === "loop";
}
