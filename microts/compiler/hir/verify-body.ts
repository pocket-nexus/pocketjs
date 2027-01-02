// The walk over the functions: scoping, control flow and the typing of statements. The
// typing of each expression is in `verify-expr.ts` and the files of the dialects.

import { unreachable } from "../support/assert.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { HirExpr, HirFnDef, HirForStmt, HirGlobalInitStmt, HirLocalOrigin, HirReturnStmt, HirStmt, HirSwitchStmt } from "./nodes.ts";
import { isCoreExpr } from "./nodes.ts";
import type { VueInjectExpr, VueProvideExpr, VueSfcInfo } from "./ops-vue.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { verifyCoreExpr } from "./verify-expr.ts";
import { verifyFlow } from "./verify-flow.ts";
import { verifyInjections } from "./verify-injections.ts";
import { verifyOp } from "./verify-ops.ts";
import type { HirIssueSubject } from "./verify-rules.ts";
import { collectCaptures, verifyScopes } from "./verify-scope.ts";
import { verifySwitch } from "./verify-switch.ts";
import { forEachChildExpr, forEachChildStmt, forEachSfcExpr, forEachStmtExpr, isLoopStmt, seqStmts } from "./visit.ts";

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
  /** The thunk definitions a node names. */
  readonly thunks: Set<DefId>;
  readonly injections: (VueProvideExpr | VueInjectExpr)[];
}

export function verifyBodies(cx: VerifyContext): void {
  const state: ProgramState = { exprIds: new Set(), declared: new Set(), referenced: new Map(), initialised: new Set(), thunks: new Set(), injections: [] };
  for (const def of cx.program.defs) if (def.kind === "fn") new BodyVerifier(cx, state, cx.scopeOf(def)).fn(def);
  verifyInjections(cx, state.injections);
  // With a reported error the frontend may have dropped the declaration.
  if (cx.options.allowErrors === true) return;
  for (const [id, expr] of state.referenced) {
    if (!state.declared.has(id)) cx.expr(expr, "declare-missing", false, `local ${cx.localAt(id)?.name ?? id} is declared by a statement, a binder or a parameter`);
  }
  verifyPaths(cx, state.declared);
  for (const def of cx.program.defs) {
    if (def.kind === "global") cx.def(def, "global-init-once", state.initialised.has(def.id), "the module's init function initialises the binding");
  }
}

/**
 * The rules about the order in which the nodes of a function run. A node that is a part of
 * itself has none, so they apply to programs in which no node is used twice.
 */
function verifyPaths(cx: VerifyContext, declared: ReadonlySet<LocalId>): void {
  if (cx.issues.some((issue) => issue.rule === "expr-id")) return;
  const captures = collectCaptures(cx.program);
  for (const def of cx.program.defs) {
    if (def.kind !== "fn") continue;
    verifyScopes(cx, captures, declared, def);
    verifyFlow(cx, def);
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
    if (fn.vue !== null) this.macros(fn.vue);
    for (const stmt of fn.body.stmts) this.stmt(stmt, "body");
  }

  private macros(info: VueSfcInfo): void {
    const { cx } = this;
    forEachSfcExpr(info, (expr) => this.expr(expr));
    for (const { value } of info.expose) this.inPlace(value);
    for (const { name, ty, default: value } of [...info.props, ...info.models]) {
      if (value === null || !this.sound(value)) continue;
      const given = cx.deferred(value, `the default of ${name}`);
      if (given !== null && cx.isSound(ty)) cx.expr(value, "sfc-default", given === ty, `the default of ${name} has the type ${cx.tyText(ty)}`, given);
    }
  }

  // Statements

  /** `at`: whether the statement is one of the body of the function or of the header of a `for`. */
  private stmt(stmt: HirStmt, at: "body" | "header" | "nested" = "nested"): void {
    forEachStmtExpr(stmt, (expr) => {
      this.expr(expr);
      this.inPlace(expr);
    });
    const frame = frameOf(stmt);
    if (stmt.kind === "labeled") {
      const nested = this.control.some((f) => f.kind === "label" && f.label === stmt.label);
      this.cx.stmt(stmt, "label-unique", !nested, `no statement around it has the label ${stmt.label}`);
    }
    if (frame !== null) this.control.push(frame);
    if (stmt.kind === "forOf") this.declare(stmt.binder, ["binder", "temp"], { kind: "stmt", stmt }, stmt.span);
    forEachChildStmt(stmt, (child) => this.stmt(child, stmt.kind === "for" && stmt.init.includes(child) ? "header" : "nested"));
    if (frame !== null) this.control.pop();
    this.rules(stmt, at);
  }

  private rules(stmt: HirStmt, at: "body" | "header" | "nested"): void {
    const { cx } = this;
    switch (stmt.kind) {
      case "let": {
        // A variable of another origin in a header is reported for the whole header.
        this.declare(stmt.local, at === "header" ? ["let", "loop", "temp"] : ["let", "temp"], { kind: "stmt", stmt }, stmt.span);
        const local = cx.localAt(stmt.local);
        if (stmt.init === null || local === null || !this.sound(stmt.init) || !cx.isSound(local.ty)) return;
        return cx.stmt(stmt, "let-type", stmt.init.ty === local.ty, `the initialiser has the type ${cx.tyText(local.ty)} of ${local.name}`, stmt.init.ty);
      }
      case "globalInit":
        return this.globalInit(stmt, at === "body");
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

  private globalInit(stmt: HirGlobalInitStmt, unconditional: boolean): void {
    const { cx, scope } = this;
    const def = cx.defAt(stmt.def);
    if (def === null) return cx.stmt(stmt, "dangling-id", false, `definition ${stmt.def} exists`);
    if (def.kind !== "global") return cx.stmt(stmt, "global-init-place", false, `${def.name} is a module-level binding of a source module`);
    const inPlace = scope.fn.role === "module-init" && scope.fn.module === def.module && unconditional;
    cx.stmt(stmt, "global-init-place", inPlace, `${def.name} is initialised by a statement of the body of the init function of its module`);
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

  /** `written`: the expression is the target of an assignment. */
  private expr(expr: HirExpr, written = false): void {
    const { cx, state, scope } = this;
    const issued = Number.isInteger(expr.id) && expr.id >= 0 && expr.id < cx.program.exprCount;
    const repeated = state.exprIds.has(expr.id);
    cx.expr(expr, "expr-id", issued && !repeated, `the id ${expr.id} is below ${cx.program.exprCount} and belongs to one node`);
    // The same node again, which may be a part of itself.
    if (repeated) return;
    state.exprIds.add(expr.id);

    if (expr.kind === "error") return cx.expr(expr, "error-node", cx.options.allowErrors === true, "a rejected construct has a diagnostic");
    const usable = cx.usable(expr.ty, scope.enclosing, { kind: "expr", expr }, expr.span);

    if (expr.kind === "local" && !state.referenced.has(expr.local) && cx.localAt(expr.local) !== null) state.referenced.set(expr.local, expr);
    if (expr.kind === "vue.provide" || expr.kind === "vue.inject") state.injections.push(expr);
    if (cx.isThunk(expr)) this.thunkNode(expr);
    if (expr.kind === "await") cx.expr(expr, "await-async", scope.fn.async, "an await is in an async function");
    if (expr.kind === "optChain") this.declare(expr.binder, ["binder", "temp"], { kind: "expr", expr }, expr.span);

    for (const stmt of seqStmts(expr)) this.stmt(stmt);
    let sound = usable;
    forEachChildExpr(expr, (child) => {
      this.expr(child, expr.kind === "assign" && expr.place === child);
      sound &&= this.sound(child);
    });
    const before = cx.issues.length;
    if (!isCoreExpr(expr)) verifyOp(cx, scope, expr, sound);
    else if (sound) verifyCoreExpr(cx, scope, expr, written);
    // A rule that fails may not get to all positions of the node.
    if (sound && cx.issues.length === before) forEachChildExpr(expr, (child) => this.inPlace(child));
  }

  /** A thunk stands for the expression of its position, so its function has one use. */
  private thunkNode(expr: HirExpr): void {
    const { cx, state, scope } = this;
    if (expr.kind !== "lambda") return;
    cx.expr(expr, "thunk-node", !state.thunks.has(expr.def) && cx.fnAt(expr.def)?.parent === scope.fn.id, "one node, in the function around the thunk, names it");
    state.thunks.add(expr.def);
  }

  /** Reports a thunk that no rule accepted as the value of a deferred position. */
  private inPlace(expr: HirExpr): void {
    this.cx.expr(expr, "deferred", !this.cx.isStrayThunk(expr), "a thunk is in a position that is evaluated apart from its parent");
  }

  private sound(expr: HirExpr): boolean {
    return this.cx.isSound(expr.ty);
  }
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
      return { kind: "label", label: stmt.label, loop: labelsLoop(stmt.body) };
    case "let":
    case "globalInit":
    case "expr":
    case "if":
    case "break":
    case "continue":
    case "return":
    case "throw":
    case "block":
      return null;
    default:
      return unreachable(stmt, "statement");
  }
}

/** A loop may have several labels. */
function labelsLoop(stmt: HirStmt): boolean {
  return stmt.kind === "labeled" ? labelsLoop(stmt.body) : isLoopStmt(stmt);
}
