// Typing rules of the task operations. The rule id is the node kind.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirExpr } from "./nodes.ts";
import type { TaskAnimateExpr, TaskExpr, TaskJoinExpr } from "./ops-task.ts";
import type { VerifyContext } from "./verify-context.ts";
import { isQuantityIn, verifyAnimatable } from "./verify-view.ts";

/** How a tween ends. */
const OUTCOMES = ["ended", "replaced", "dropped"] as const;

export function verifyTaskOp(cx: VerifyContext, expr: TaskExpr): void {
  const { q, types } = cx;
  const requires = (ok: boolean, law: string, found?: TyId): void => cx.expr(expr, expr.kind, ok, law, found);
  const yieldsWait = (): void => requires(q.isTaskOf(expr.ty, types.unit), "the result is a task without a value", expr.ty);
  const onNode = (node: HirExpr): void => requires(node.ty === types.noderef, "the target is a node reference", node.ty);
  switch (expr.kind) {
    case "task.frames":
      requires(q.isInteger(expr.count.ty), "the count is an integer", expr.count.ty);
      return yieldsWait();
    case "task.after":
      requires(isQuantityIn(cx, expr.ms.ty, "Ms"), "the delay is a number or a duration", expr.ms.ty);
      return yieldsWait();
    case "task.until":
      requires(q.isFn(expr.predicate.ty, [], types.bool), "the predicate is fn() → bool", expr.predicate.ty);
      return yieldsWait();
    case "task.join":
      return verifyJoin(cx, expr);
    case "task.all": {
      const results = expr.members.map((member) => q.as(member.ty, "task")?.result ?? null);
      const tasks = results.filter((ty) => ty !== null);
      requires(tasks.length === results.length, "every member is a task");
      const settled = q.as(expr.ty, "task");
      return requires(settled !== null && q.isTupleOf(settled.result, tasks), "the result is a task of the tuple of the members' results", expr.ty);
    }
    case "task.any": {
      requires(expr.members.length > 0, "there is a member");
      for (const member of expr.members) requires(member.ty === expr.ty && q.is(member.ty, "task"), "every member is a task of the type of the result", member.ty);
      return;
    }
    case "task.cancel": {
      const fn = q.as(expr.target.ty, "fn");
      requires(fn?.async === true, "the target is an async function", expr.target.ty);
      return requires(expr.ty === types.unit, "the result is unit", expr.ty);
    }
    case "task.animate": {
      onNode(expr.node);
      verifyAnimatable(cx, expr, expr.prop, expr.to.ty);
      for (const time of [expr.options?.duration ?? null, expr.options?.delay ?? null]) {
        if (time !== null) requires(isQuantityIn(cx, q.withoutOption(time.ty), "Ms"), "a time is a number or a duration", time.ty);
      }
      const easing = expr.options?.easing ?? null;
      if (easing !== null) verifyEasing(cx, expr, easing);
      const outcome = q.enumDef(q.as(expr.ty, "task")?.result ?? expr.ty)?.variants ?? [];
      const complete = outcome.length === OUTCOMES.length && OUTCOMES.every((name) => outcome.includes(name));
      return requires(complete, `the result is a task of ${OUTCOMES.map((name) => `"${name}"`).join(" | ")}`, expr.ty);
    }
    case "task.jump":
      onNode(expr.node);
      verifyAnimatable(cx, expr, expr.prop, expr.value.ty);
      return requires(expr.ty === types.unit, "the result is unit", expr.ty);
    default:
      return unreachable(expr, "task operation");
  }
}

/** The result is the union of `{ kind: "done", value }` and `{ kind: "cancelled" }`. */
function verifyJoin(cx: VerifyContext, expr: TaskJoinExpr): void {
  const { q } = cx;
  const task = q.as(expr.task.ty, "task");
  if (task === null) return cx.expr(expr, expr.kind, false, "the operand is a task", expr.task.ty);
  const settled = q.as(expr.ty, "task");
  const union = settled === null ? null : q.unionDef(settled.result);
  const done = union?.variants.find((v) => v.tag === "done");
  const cancelled = union?.variants.find((v) => v.tag === "cancelled");
  if (union?.discriminant !== "kind" || union.variants.length !== 2 || done === undefined || cancelled === undefined) {
    return cx.expr(expr, expr.kind, false, 'the result is a task of a union with the members "done" and "cancelled"', expr.ty);
  }
  const [value, ...more] = q.fields(done.shape).filter((f) => f.name !== "kind");
  cx.expr(expr, expr.kind, more.length === 0 && q.fields(cancelled.shape).length === 1, 'the members have "kind", and "done" has "value" besides', expr.ty);
  // A task without a result settles with a `value` that is undefined, or with none.
  const fits = value === undefined ? task.result === cx.types.unit : value.name === "value" && q.isValueOf(task.result, value);
  cx.expr(expr, expr.kind, fits, `the member "done" holds a value of the type ${cx.tyText(task.result)}`, expr.ty);
}

function verifyEasing(cx: VerifyContext, expr: TaskAnimateExpr, easing: HirExpr): void {
  const names = cx.q.enumDef(cx.q.withoutOption(easing.ty))?.variants;
  if (names === undefined) return cx.expr(expr, expr.kind, false, "the easing is one of a set of names", easing.ty);
  const { vocab } = cx.options;
  if (vocab === undefined) return;
  for (const name of names) cx.expr(expr, "vocab-easing", typeof name === "string" && vocab.easing(name) !== undefined, `${name} is an easing`);
}
