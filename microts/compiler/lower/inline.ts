// Callbacks of intrinsics.
//
// `lowerCallback` evaluates what an intrinsic calls, once, before its loop. `runCallback`
// runs it for one list of arguments. An inline lambda is expanded: its parameters are bound
// to the arguments, which are operands or places, and a `return` stores the value and
// leaves a labelled block. Every other callback is a call.

import type { HirExpr, HirFnDef, HirIntrinsicExpr, HirStmt } from "../hir/nodes.ts";
import { unreachedCode } from "../hir/verify-flow.ts";
import { walkFn, walkStmt } from "../hir/visit.ts";
import { rv } from "../mir/construct.ts";
import type { Place } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { ClosureId, LabelId, LocalId } from "../support/ids.ts";
import { type Arg, type BoundFn, type Target, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { lowerEffect, lowerExpr, lowerInto } from "./expr.ts";
import { callFn, passedTo } from "./invoke.ts";
import { hold } from "./notes.ts";
import { lowerPlace } from "./place.ts";
import { canWrite } from "./place-writes.ts";
import { lowerScope, lowerStmt } from "./stmt.ts";
import { valueOf } from "./targets.ts";

/** What an intrinsic calls at a callback position. */
export type Callback =
  | { readonly kind: "inline"; readonly def: HirFnDef }
  | { readonly kind: "direct"; readonly fn: BoundFn; readonly params: number }
  /** A function value, held in a place or a temporary. */
  | { readonly kind: "class"; readonly class: ClosureId; readonly self: Arg; readonly params: number };

/** The callback of an intrinsic at an argument position that has an argument. */
export function lowerCallback(cx: FnCx, expr: HirIntrinsicExpr, index: number): Callback {
  const { closures, program } = cx.shared;
  const callee = closures.callback(expr.id, index);
  const value = () => hold(cx, lowerPlace(cx, expr.args[index] ?? bug(`the intrinsic "${expr.op}" has no argument ${index}`)));
  const params = arity(cx, expr.args[index]);
  switch (callee.kind) {
    case "inline": {
      const def = program.defs.get(callee.def);
      return def.kind === "fn" ? { kind: "inline", def } : bug("an inline lambda is a function");
    }
    case "direct":
      return { kind: "direct", fn: cx.boundFn(callee.def), params };
    case "param": {
      const fn = cx.resolve({ kind: "param", param: callee.param });
      return fn !== null ? { kind: "direct", fn, params } : { kind: "class", class: callee.class, self: value(), params };
    }
    case "class":
      return { kind: "class", class: callee.class, self: value(), params };
    default:
      return unreachable(callee, "callback");
  }
}

/**
 * Runs a callback. `args` are the arguments the intrinsic has for it; the callback takes a
 * prefix of them. The result goes to `into`; with null it is not used.
 */
export function runCallback(cx: FnCx, callback: Callback, args: readonly Arg[], into: Place | null): void {
  switch (callback.kind) {
    case "inline":
      return expandInline(cx, callback.def, args, into);
    case "direct": {
      const given = args.slice(0, callback.params);
      // A callback is given values, never functions, so nothing is bound statically.
      const instance = cx.shared.instances.request(callback.fn, given.map(() => null), "value");
      return store(cx, into, () => callFn(cx, instance.fn, passedTo(instance, given)));
    }
    case "class":
      return store(cx, into, () => cx.shared.closureValues.call(cx, callback.class, callback.self, args.slice(0, callback.params)));
    default:
      return unreachable(callback, "callback");
  }
}

/**
 * Expands the body of an inline lambda in the open block. A `return` stores its value in
 * `into` and leaves a labelled block; one at the end of the body leaves nothing.
 */
export function expandInline(cx: FnCx, def: HirFnDef, args: readonly Arg[], into: Place | null): void {
  const { f } = cx;
  const last = def.body.stmts.at(-1);
  const before = last?.kind === "return" ? def.body.stmts.slice(0, -1) : def.body.stmts;
  cx.leaveOut(unreachedCode(cx.shared.types, def.body.stmts));
  f.scope(() => {
    for (const [i, { local }] of def.params.entries()) bindParam(cx, def, local, args[i] ?? bug("an inline lambda has more parameters than arguments"));
    const body = (label: LabelId | null): void =>
      // Without an inner `return` nothing jumps to the label.
      cx.withReturn({ kind: "inline", into, label: label ?? f.newLabel() }, () => {
        lowerScope(cx, before, () => {
          for (const stmt of before) lowerStmt(cx, stmt);
          if (last?.kind !== "return" || last.value === null || cx.isLeftOut(last)) return;
          const { value } = last;
          f.withSpan(last.span, () => (into === null ? lowerEffect(cx, value) : lowerInto(cx, value, into)));
        });
      });
    if (before.some(returns)) f.block(body);
    else body(null);
  });
}

/**
 * Gives a parameter its meaning. It stands for the argument itself when it is a name of it,
 * and otherwise as long as nothing in the body changes the argument or the parameter.
 */
function bindParam(cx: FnCx, def: HirFnDef, param: LocalId, arg: Arg): void {
  const named = arg.kind === "operand" ? (arg.operand.kind === "const" ? null : target(arg.operand.place)) : arg;
  const isName = cx.shared.alias.local(param).kind === "alias";
  const changes = (at: Target): boolean => canWrite(cx, { block: def.body, own: param }, at);
  const isKept = isName || named === null || !changes(named.kind === "optional" ? named.payload : named);
  if (isKept && !isAssigned(cx, def, param)) return cx.bind(param, named === null ? arg : hold(cx, named));
  cx.declare(param, rv.use(valueOf(cx, arg)));
}

/** Whether the body, or a lambda it runs, assigns the variable. */
function isAssigned(cx: FnCx, def: HirFnDef, local: LocalId): boolean {
  if (cx.shared.closures.lambdas.some(({ captures }) => captures.some((capture) => capture.local === local && capture.assigned))) return true;
  let found = false;
  walkFn(def, {
    enterExpr: (expr) => {
      found ||= expr.kind === "assign" && expr.place.kind === "local" && expr.place.local === local;
      return !found;
    },
  });
  return found;
}

function returns(stmt: HirStmt): boolean {
  let found = false;
  walkStmt(stmt, {
    enterStmt: (at) => {
      found ||= at.kind === "return";
      return !found;
    },
  });
  return found;
}

function store(cx: FnCx, into: Place | null, run: () => ReturnType<typeof lowerExpr>): void {
  const result = run();
  if (into !== null) cx.f.assign(into, rv.use(result));
}

/** The number of parameters of a function-typed expression. */
function arity(cx: FnCx, expr: HirExpr | undefined): number {
  const ty = expr === undefined ? null : cx.shared.types.get(expr.ty);
  return ty?.kind === "fn" ? ty.params.length : bug("a callback is a function");
}
