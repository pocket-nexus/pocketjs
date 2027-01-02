// The rules of the dialect operations: a program uses those of its own dialect, and each
// node satisfies the rule named after its kind.

import { isSolidExpr, isTaskExpr, isViewExpr, isVueExpr } from "./nodes.ts";
import type { SolidExpr } from "./ops-solid.ts";
import type { TaskExpr } from "./ops-task.ts";
import type { ViewExpr } from "./ops-view.ts";
import type { VueExpr } from "./ops-vue.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { verifySolidOp } from "./verify-solid.ts";
import { verifyTaskOp } from "./verify-task.ts";
import { verifyViewOp } from "./verify-view.ts";
import { verifyVueOp } from "./verify-vue.ts";

/** `sound`: the types of the node and of its parts have no defect, so they can be compared. */
export function verifyOp(cx: VerifyContext, scope: FnScope, expr: TaskExpr | ViewExpr | SolidExpr | VueExpr, sound: boolean): void {
  const { dialect } = cx.program;
  const foreign = dialect === "solid" ? isVueExpr(expr) : isSolidExpr(expr);
  cx.expr(expr, "dialect", !foreign, `the operation belongs to the dialect of the program, which is ${dialect}`);
  if (!sound) return;
  if (isTaskExpr(expr)) return verifyTaskOp(cx, expr);
  if (isViewExpr(expr)) return verifyViewOp(cx, expr);
  return isSolidExpr(expr) ? verifySolidOp(cx, expr) : verifyVueOp(cx, scope, expr);
}
