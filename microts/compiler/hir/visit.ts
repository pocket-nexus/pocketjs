// Traversal of HIR. The switches in this file are the only ones that know which parts
// a node has; every other traversal is derived from them.

import { unreachable } from "../support/assert.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { HirBlock, HirExpr, HirFnDef, HirGlobalExpr, HirLocalExpr, HirLogicalExpr, HirProgram, HirStmt } from "./nodes.ts";
import type { SolidEquals } from "./ops-solid.ts";
import type { HostAttr } from "./ops-view.ts";
import type { VueReactiveValueExpr, VueRefValueExpr, VueSfcInfo } from "./ops-vue.ts";

export { exprKinds, stmtKinds } from "./kinds.ts";

type OnExpr = (expr: HirExpr) => void;

// ------------------------------------------------------------------------------------
// Parts of an expression
// ------------------------------------------------------------------------------------

/**
 * The direct sub-expressions, in evaluation order. Alternatives of which at most one is
 * evaluated (`cond`, a `Show` and its fallback) come after their condition.
 *
 * Not included: the body of a `lambda`, which is a definition of its own also when it is
 * the thunk of a deferred position, and the statements of a `seq`, which `seqStmts` gives
 * and which run before its value.
 */
export function forEachChildExpr(expr: HirExpr, fn: OnExpr): void {
  switch (expr.kind) {
    case "literal":
    case "enumLit":
    case "local":
    case "global":
    case "fnRef":
    case "lambda":
    case "error":
    case "view.classLit":
    case "view.createNodeRef":
    case "solid.text":
    case "vue.model":
    case "vue.hasSlot":
      return;
    case "unary":
      return fn(expr.operand);
    case "binary":
    case "logical":
      fn(expr.left);
      return fn(expr.right);
    case "cond":
      fn(expr.cond);
      fn(expr.then);
      return fn(expr.else);
    case "call":
      fn(expr.callee);
      return each(expr.args, fn);
    case "intrinsic":
    case "vue.emit":
      return each(expr.args, fn);
    case "field":
    case "tupleField":
      return fn(expr.object);
    case "index":
      fn(expr.object);
      return fn(expr.index);
    case "keyedField":
      fn(expr.object);
      return fn(expr.key);
    case "optChain":
      fn(expr.base);
      return fn(expr.body);
    case "object":
    case "array":
      return eachValue(expr.parts, fn);
    case "tuple":
      return each(expr.elems, fn);
    case "template":
    case "vue.text":
      for (const part of expr.parts) if (part.kind === "expr") fn(part.value);
      return;
    case "assign":
      fn(expr.place);
      return fn(expr.value);
    case "coerce":
    case "narrow":
    case "await":
    case "seq":
    case "solid.insert":
    case "vue.reactive":
    case "vue.provide":
      return fn(expr.value);

    case "task.frames":
      return fn(expr.count);
    case "task.after":
      return fn(expr.ms);
    case "task.until":
      return fn(expr.predicate);
    case "task.join":
      return fn(expr.task);
    case "task.all":
    case "task.any":
      return each(expr.members, fn);
    case "task.cancel":
      return fn(expr.target);
    case "task.animate":
      fn(expr.node);
      fn(expr.to);
      if (expr.options === null) return;
      optional(expr.options.duration, fn);
      optional(expr.options.easing, fn);
      return optional(expr.options.delay, fn);
    case "task.jump":
      fn(expr.node);
      return fn(expr.value);

    case "view.classList":
      for (const part of expr.parts) {
        fn(part.value);
        optional(part.when, fn);
      }
      return;

    case "solid.createSignal":
      optional(expr.init, fn);
      return equalsExpr(expr.equals, fn);
    case "solid.setSignal":
      fn(expr.setter);
      return fn(expr.value);
    case "solid.createMemo":
      fn(expr.compute);
      optional(expr.init, fn);
      return equalsExpr(expr.equals, fn);
    case "solid.createEffect":
      fn(expr.fn);
      return optional(expr.init, fn);
    case "solid.on":
      each(expr.deps, fn);
      return fn(expr.fn);
    case "solid.batch":
    case "solid.untrack":
    case "solid.onMount":
    case "solid.onCleanup":
    case "solid.children":
    case "vue.watchEffect":
    case "vue.onWatcherCleanup":
    case "vue.lifecycle":
      return fn(expr.fn);
    case "solid.createContext":
    case "vue.inject":
      return optional(expr.default, fn);
    case "solid.useContext":
      return fn(expr.context);
    case "solid.mergeProps":
      return each(expr.sources, fn);
    case "solid.splitProps":
      return fn(expr.props);
    case "solid.createSelector":
      return fn(expr.source);
    case "solid.element":
      eachAttr(expr.attrs, fn);
      return each(expr.children, fn);
    case "solid.fragment":
    case "vue.fragment":
      return each(expr.children, fn);
    case "solid.component":
      fn(expr.callee);
      return eachValue(expr.props, fn);
    case "solid.cond":
      fn(expr.test);
      fn(expr.then);
      return optional(expr.else, fn);
    case "solid.show":
      fn(expr.when);
      fn(expr.children);
      return optional(expr.fallback, fn);
    case "solid.switch":
      for (const match of expr.matches) {
        fn(match.when);
        fn(match.children);
      }
      return optional(expr.fallback, fn);
    case "solid.for":
      fn(expr.each);
      optional(expr.by, fn);
      fn(expr.children);
      return optional(expr.fallback, fn);
    case "solid.provider":
      fn(expr.context);
      fn(expr.value);
      return fn(expr.children);

    case "vue.ref":
      return optional(expr.init, fn);
    case "vue.refValue":
    case "vue.triggerRef":
      return fn(expr.ref);
    case "vue.reactiveValue":
      return fn(expr.reactive);
    case "vue.computed":
      fn(expr.get);
      return optional(expr.set, fn);
    case "vue.toRef":
      return fn(expr.source);
    case "vue.watch":
      each(expr.sources, fn);
      return fn(expr.callback);
    case "vue.nextTick":
      return optional(expr.fn, fn);
    case "vue.element":
      // `createVNode(type, { key, …attrs }, children)`.
      optional(expr.key, fn);
      eachAttr(expr.attrs, fn);
      each(expr.children, fn);
      // `withDirectives(vnode, …)`: the condition is an argument after the element.
      return optional(expr.show, fn);
    case "vue.if":
      for (const branch of expr.branches) {
        optional(branch.cond, fn);
        fn(branch.body);
      }
      return;
    case "vue.for":
      fn(expr.source);
      optional(expr.key, fn);
      return fn(expr.row);
    case "vue.component":
      optional(expr.key, fn);
      eachValue(expr.props, fn);
      eachAttr(expr.attrs, fn);
      for (const listener of expr.listeners) fn(listener.handler);
      optional(expr.ref, fn);
      for (const slot of expr.slots) {
        optional(slot.when, fn);
        fn(slot.content);
      }
      return optional(expr.show, fn);
    case "vue.slotOutlet":
      eachValue(expr.props, fn);
      return optional(expr.fallback, fn);
    default:
      return unreachable(expr, "HIR expression");
  }
}

/** The statements an expression runs before its value: those of a `seq`, none for any other kind. */
export function seqStmts(expr: HirExpr): readonly HirStmt[] {
  return expr.kind === "seq" ? expr.stmts : [];
}

/** The expressions in the macro declarations of a component: defaults, then exposed values. */
export function forEachSfcExpr(info: VueSfcInfo, fn: OnExpr): void {
  forEachSfcDefault(info, fn);
  forEachSfcExpose(info, fn);
}

/** The defaults of props and models. They belong to the setup function and are evaluated before its body. */
export function forEachSfcDefault(info: VueSfcInfo, fn: OnExpr): void {
  for (const prop of info.props) optional(prop.default, fn);
  for (const model of info.models) optional(model.default, fn);
}

/** The exposed values, which are evaluated after the body and in its scope. */
export function forEachSfcExpose(info: VueSfcInfo, fn: OnExpr): void {
  eachValue(info.expose, fn);
}

function eachAttr(attrs: readonly HostAttr[], fn: OnExpr): void {
  for (const attr of attrs) {
    switch (attr.kind) {
      case "class":
      case "prop":
        fn(attr.value);
        break;
      case "style":
        eachValue(attr.entries, fn);
        break;
      case "event":
        fn(attr.handler);
        break;
      case "ref":
        fn(attr.target);
        break;
      default:
        unreachable(attr, "host attribute");
    }
  }
}

function equalsExpr(equals: SolidEquals, fn: OnExpr): void {
  switch (equals.kind) {
    case "identity":
    case "never":
      return;
    case "fn":
      return fn(equals.fn);
    default:
      return unreachable(equals, "equals option");
  }
}

function each(exprs: readonly HirExpr[], fn: OnExpr): void {
  for (const expr of exprs) fn(expr);
}

/** For parts whose every kind holds one expression, `value`. */
function eachValue(parts: readonly { readonly value: HirExpr }[], fn: OnExpr): void {
  for (const part of parts) fn(part.value);
}

function optional(expr: HirExpr | null, fn: OnExpr): void {
  if (expr !== null) fn(expr);
}

// ------------------------------------------------------------------------------------
// Parts of a statement
// ------------------------------------------------------------------------------------

interface StmtPartFns {
  readonly expr: OnExpr;
  /** A statement that is not in a nested block: the header of a `for`, the body of a label. */
  readonly stmt: (stmt: HirStmt) => void;
  readonly block: (block: HirBlock) => void;
}

/**
 * The direct parts of a statement in the order control first reaches them. The labels
 * of a `switch` clause come before its body, and clauses are in source order.
 */
function forEachStmtPart(stmt: HirStmt, on: StmtPartFns): void {
  switch (stmt.kind) {
    case "let":
      return optional(stmt.init, on.expr);
    case "globalInit":
      return on.expr(stmt.value);
    case "expr":
      return on.expr(stmt.expr);
    case "if":
      on.expr(stmt.cond);
      on.block(stmt.then);
      if (stmt.else !== null) on.block(stmt.else);
      return;
    case "while":
      on.expr(stmt.cond);
      return on.block(stmt.body);
    case "doWhile":
      on.block(stmt.body);
      return on.expr(stmt.cond);
    case "for":
      for (const init of stmt.init) on.stmt(init);
      optional(stmt.cond, on.expr);
      on.block(stmt.body);
      return optional(stmt.step, on.expr);
    case "forOf":
      on.expr(stmt.iterable);
      return on.block(stmt.body);
    case "switch":
      on.expr(stmt.scrutinee);
      for (const clause of stmt.clauses) {
        each(clause.tests, on.expr);
        on.block(clause.body);
      }
      return;
    case "break":
    case "continue":
      return;
    case "return":
      return optional(stmt.value, on.expr);
    case "throw":
      return on.expr(stmt.value);
    case "block":
      return on.block(stmt.block);
    case "labeled":
      return on.stmt(stmt.body);
    default:
      return unreachable(stmt, "HIR statement");
  }
}

function ignore(): void {}

/** The expressions of the statement itself, without those of nested statements. */
export function forEachStmtExpr(stmt: HirStmt, fn: OnExpr): void {
  forEachStmtPart(stmt, { expr: fn, stmt: ignore, block: ignore });
}

/**
 * The blocks directly below a statement. The header of a `for` and the body of a
 * `labeled` statement are not blocks; `forEachChildStmt` reaches them.
 */
export function forEachNestedBlock(stmt: HirStmt, fn: (block: HirBlock) => void): void {
  forEachStmtPart(stmt, { expr: ignore, stmt: ignore, block: fn });
}

/** The statements directly below a statement, including those of its blocks. */
export function forEachChildStmt(stmt: HirStmt, fn: (stmt: HirStmt) => void): void {
  forEachStmtPart(stmt, { expr: ignore, stmt: fn, block: (block) => block.stmts.forEach((s) => fn(s)) });
}

/** The statements that repeat their body: the targets of `continue`. */
export function isLoopStmt(stmt: HirStmt): boolean {
  return stmt.kind === "while" || stmt.kind === "doWhile" || stmt.kind === "for" || stmt.kind === "forOf";
}

// ------------------------------------------------------------------------------------
// Walks
// ------------------------------------------------------------------------------------

/**
 * Hooks of a walk. `enter…` runs before the parts of a node and `leave…` after them.
 * When `enter…` returns false, the parts and the `leave…` of that node are skipped.
 */
export interface HirVisitor {
  enterExpr?(expr: HirExpr): boolean | void;
  leaveExpr?(expr: HirExpr): void;
  enterStmt?(stmt: HirStmt): boolean | void;
  leaveStmt?(stmt: HirStmt): void;
}

export function walkExpr(expr: HirExpr, visitor: HirVisitor): void {
  if (visitor.enterExpr?.(expr) === false) return;
  for (const stmt of seqStmts(expr)) walkStmt(stmt, visitor);
  forEachChildExpr(expr, (child) => walkExpr(child, visitor));
  visitor.leaveExpr?.(expr);
}

export function walkStmt(stmt: HirStmt, visitor: HirVisitor): void {
  if (visitor.enterStmt?.(stmt) === false) return;
  forEachStmtPart(stmt, {
    expr: (expr) => walkExpr(expr, visitor),
    stmt: (child) => walkStmt(child, visitor),
    block: (block) => walkBlock(block, visitor),
  });
  visitor.leaveStmt?.(stmt);
}

export function walkBlock(block: HirBlock, visitor: HirVisitor): void {
  for (const stmt of block.stmts) walkStmt(stmt, visitor);
}

/**
 * One function: its body, and for a single-file component the macro defaults before the
 * body and the exposed values after it. The bodies of the lambdas it creates are not
 * part of it.
 */
export function walkFn(fn: HirFnDef, visitor: HirVisitor): void {
  const onExpr: OnExpr = (expr) => walkExpr(expr, visitor);
  if (fn.vue !== null) forEachSfcDefault(fn.vue, onExpr);
  walkBlock(fn.body, visitor);
  if (fn.vue !== null) forEachSfcExpose(fn.vue, onExpr);
}

/** Every function of the program once, in definition order; a lambda or a thunk is a definition like any other. */
export function walkProgram(program: HirProgram, visitor: HirVisitor): void {
  for (const def of program.defs) if (def.kind === "fn") walkFn(def, visitor);
}

// ------------------------------------------------------------------------------------
// Places
// ------------------------------------------------------------------------------------

/** What holds the storage a place is part of. */
export type HirPlaceRoot = HirLocalExpr | HirGlobalExpr | VueRefValueExpr | VueReactiveValueExpr;

/** The root of a place expression, or null when the expression is not a place; see `HirAssignExpr`. */
export function placeRoot(expr: HirExpr): HirPlaceRoot | null {
  let at = expr;
  for (;;) {
    switch (at.kind) {
      case "local":
      case "global":
      case "vue.refValue":
      case "vue.reactiveValue":
        return at;
      case "field":
      case "keyedField":
      case "tupleField":
      case "index":
        at = at.object;
        break;
      case "narrow":
        at = at.value;
        break;
      case "coerce":
        // The storage of a newtype is that of its base.
        if (at.how !== "newtype-unwrap") return null;
        at = at.value;
        break;
      default:
        // The place grammar is closed: an expression of any other kind is not a place.
        return null;
    }
  }
}

export function isPlaceExpr(expr: HirExpr): boolean {
  return placeRoot(expr) !== null;
}

/**
 * `x ?? null` and `x ?? undefined`: the value of `x` with another absent value. It holds the
 * object that `x` holds and no other, so where `x` names a place, this names the same one.
 */
export function changesAbsence(types: TypeInterner, { op, left, right, ty }: HirLogicalExpr): boolean {
  if (op !== "coalesce" || right.kind !== "literal" || (right.value.kind !== "none" && right.value.kind !== "null")) return false;
  const [from, to] = [types.get(left.ty), types.get(ty)];
  return from.kind === "option" && to.kind === "option" && from.inner === to.inner;
}
