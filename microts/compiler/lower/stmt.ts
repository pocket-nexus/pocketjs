// Statements. A statement pushes to the open block of `cx.f`; its span is set while it is
// lowered. Loops are in `stmt-loops.ts` and `switch` is in `stmt-switch.ts`.

import type { HirBlock, HirExpr, HirLabeledStmt, HirLetStmt, HirReturnStmt, HirStmt } from "../hir/nodes.ts";
import { unreachedCode } from "../hir/verify-flow.ts";
import { isLoopStmt } from "../hir/visit.ts";
import { op, rv } from "../mir/construct.ts";
import type { Operand, Rvalue } from "../mir/nodes.ts";
import { unreachable } from "../support/assert.ts";
import type { LocalId } from "../support/ids.ts";
import type { FnCx } from "./context.ts";
import { isControl, lowerCondition } from "./expr-control.ts";
import { lowerEffect, lowerExpr, lowerInto } from "./expr.ts";
import { displayText } from "./expr-text.ts";
import { hold, noteConstant } from "./notes.ts";
import { lowerPlace } from "./place.ts";
import { type PlaceAbi, returnPlace } from "./result.ts";
import { lowerLoop } from "./stmt-loops.ts";
import { lowerSwitch } from "./stmt-switch.ts";

/** The body of a function, with a `return` at its end where the source has none. */
export function lowerBody(cx: FnCx, body: HirBlock): void {
  cx.leaveOut(unreachedCode(cx.shared.types, body.stmts));
  lowerBlock(cx, body);
  if (cx.returnTarget.kind !== "function" || cx.returnTarget.result.ty !== cx.shared.types.unit) return;
  const last = body.stmts.at(-1)?.kind;
  if (last !== "return" && last !== "throw") cx.f.ret();
}

/** The statements of a block, in the open block: the caller opens a scope where the source has one. */
export function lowerBlock(cx: FnCx, { stmts }: HirBlock): void {
  lowerScope(cx, stmts, () => {
    for (const stmt of stmts) lowerStmt(cx, stmt);
  });
}

/** Lowers the statements of one scope of the source with the variables they declare. */
export function lowerScope(cx: FnCx, stmts: readonly HirStmt[], lower: () => void): void {
  cx.withScope(stmts.flatMap((stmt) => (stmt.kind === "let" ? [stmt.local] : [])), lower);
}

/**
 * A statement no path leads to is left out. The checks of the program have seen it; the facts
 * about places say nothing about code that does not run.
 */
export function lowerStmt(cx: FnCx, stmt: HirStmt): void {
  if (!cx.isLeftOut(stmt)) lowerLabelled(cx, stmt, []);
}

/** `names` are the labels in front of the statement. */
function lowerLabelled(cx: FnCx, stmt: HirStmt, names: readonly string[]): void {
  cx.f.withSpan(stmt.span, () => lower(cx, stmt, names));
}

function lower(cx: FnCx, stmt: HirStmt, names: readonly string[]): void {
  const { f } = cx;
  switch (stmt.kind) {
    case "let":
      return lowerLet(cx, stmt);
    case "globalInit":
      // A binding that stands for a function has no storage.
      if (cx.shared.alias.modulePlace(stmt.def) !== null) {
        lowerEffect(cx, stmt.value);
        noteConstant(cx, stmt.def, () => lowerPlace(cx, stmt.value));
      } else if (cx.shared.closures.staticGlobal(stmt.def) === null) lowerInto(cx, stmt.value, cx.shared.state.global(f, stmt.def));
      return;
    case "expr":
      lowerEffect(cx, stmt.expr);
      // The call of a function that does not return.
      if (stmt.expr.ty === cx.shared.types.never) f.trap("unreachable");
      return;
    case "if": {
      const { else: otherwise } = stmt;
      return lowerCondition(cx, stmt.cond, () => lowerBlock(cx, stmt.then), otherwise === null ? undefined : () => lowerBlock(cx, otherwise));
    }
    case "return":
      return lowerReturn(cx, stmt);
    case "block":
      return f.scope(() => lowerBlock(cx, stmt.block));
    case "while":
    case "doWhile":
    case "for":
    case "forOf":
      return lowerLoop(cx, stmt, names);
    case "switch":
      return lowerSwitch(cx, stmt, names);
    case "labeled":
      return lowerLabel(cx, stmt, [...names, stmt.label]);
    case "break":
      return f.break_(cx.breakLabel(stmt.label));
    case "continue":
      // `continue` leaves the block around the body of the loop: see `stmt-loops.ts`.
      return f.break_(cx.continueLabel(stmt.label));
    case "throw":
      return f.trap("throw", displayText(cx, lowerExpr(cx, stmt.value)));
    default:
      return unreachable(stmt, "statement");
  }
}

function lowerLabel(cx: FnCx, { body }: HirLabeledStmt, names: readonly string[]): void {
  // A loop and a `switch` have the labels themselves.
  if (isLoopStmt(body) || body.kind === "switch" || body.kind === "labeled") return lowerLabelled(cx, body, names);
  cx.f.block((label) => cx.withJump({ names, break: label, continue: null, unlabelled: false }, () => (body.kind === "block" ? lowerBlock(cx, body.block) : lowerStmt(cx, body))));
}

// ------------------------------------------------------------------------------------
// Variables
// ------------------------------------------------------------------------------------

function lowerLet(cx: FnCx, { local, init }: HirLetStmt): void {
  const { closures, alias, program, tys } = cx.shared;
  // The name stands for a function: each use of it refers to the function.
  if (closures.staticLocal(local) !== null) return;
  const aliasing = alias.local(local);
  const early = cx.earlyPlace(local);
  if (early !== null) return init === null ? undefined : lowerInto(cx, init, early);
  if (aliasing.kind === "alias" && init !== null) {
    const ref = lowerPlace(cx, init);
    const isPlain = ref.kind === "target" && ref.steps.length === 0;
    return cx.bind(local, isPlain ? cx.alias(ref.base, aliasing.written, program.locals.get(local).name) : hold(cx, ref));
  }
  const place = closures.isPromoted(local) ? cx.shared.state.promoted(cx.f, local) : null;
  if (place !== null) {
    if (init !== null) return lowerInto(cx, init, place);
    const value = startValue(cx, local);
    if (value !== null) cx.f.assign(place, value);
    return;
  }
  if (init === null) return cx.declare(local, startValue(cx, local));
  if (!storesInside(init)) return cx.declare(local, rv.use(lowerExpr(cx, init)));
  // Each alternative of the initialiser stores its value in the variable.
  const at = cx.slot(tys.local(local), program.locals.get(local).name);
  lowerInto(cx, init, at);
  cx.bindOwn(local, { kind: "target", base: at, steps: [], ty: at.ty });
}

/** Whether `lowerInto` stores the value of the expression on more than one path, or on none. */
function storesInside(expr: HirExpr): boolean {
  if (expr.kind === "seq") return storesInside(expr.value);
  return isControl(expr) || (expr.kind === "coerce" && expr.how === "from-never");
}

/**
 * The first value of a variable the source declares without one. An option is absent. A
 * lambda that assigns the variable gets its place as an argument, and an argument has a
 * value; the checker has shown that nothing reads it.
 */
function startValue(cx: FnCx, local: LocalId): Rvalue | null {
  const { closures, tys, types } = cx.shared;
  const ty = tys.local(local);
  if (types.get(ty).kind === "option") return rv.use(op.none(ty));
  const isPassed = closures.lambdas.some(({ kind, captures }) => kind !== "inline" && captures.some((capture) => capture.local === local));
  return isPassed && tys.facts.defaultable(ty) ? rv.rt("val.default", [], ty) : null;
}

// ------------------------------------------------------------------------------------
// Return
// ------------------------------------------------------------------------------------

function lowerReturn(cx: FnCx, { value }: HirReturnStmt): void {
  const { f, returnTarget: to } = cx;
  switch (to.kind) {
    case "function": {
      if (value === null) return f.ret();
      if (to.result.kind === "place") return returnNamed(cx, to.result, value);
      // A value of type `never`: its evaluation does not complete.
      if (value.kind === "coerce" && value.how === "from-never") return lowerEffect(cx, value);
      const operand = lowerExpr(cx, value);
      return f.ret(returned(cx, operand));
    }
    case "inline":
      if (value !== null) {
        if (to.into === null) lowerEffect(cx, value);
        else lowerInto(cx, value, to.into);
      }
      return f.break_(to.label);
    default:
      return unreachable(to, "return target");
  }
}

/** Returns the place an expression names. Each alternative of `?:` returns on its own. */
function returnNamed(cx: FnCx, abi: PlaceAbi, value: HirExpr): void {
  switch (value.kind) {
    case "literal":
      return returnPlace(cx, abi, value.value.kind === "none" || value.value.kind === "null" ? null : lowerPlace(cx, value));
    case "cond":
      return lowerCondition(
        cx,
        value.cond,
        () => returnNamed(cx, abi, value.then),
        () => returnNamed(cx, abi, value.else),
      );
    case "seq":
      for (const stmt of value.stmts) lowerStmt(cx, stmt);
      return returnNamed(cx, abi, value.value);
    case "coerce":
      if (value.how === "from-never") return lowerEffect(cx, value);
      // A present value: its place is the place of the payload.
      return value.how === "some" && isControl(value.value) ? returnNamed(cx, abi, value.value) : returnPlace(cx, abi, lowerPlace(cx, value));
    default:
      // `lowerPlace` decides what any other expression names.
      return returnPlace(cx, abi, lowerPlace(cx, value));
  }
}

/** What a function gives `ret` for a result. One of the type `undefined` is written without a value. */
export function returned(cx: FnCx, operand: Operand): Operand | null {
  return operand.kind === "const" && operand.ty === cx.shared.types.unit ? null : operand;
}
