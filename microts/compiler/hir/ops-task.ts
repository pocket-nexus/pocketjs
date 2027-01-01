/**
 * Task operations, available in both dialects.
 *
 * A call of an async function is an ordinary `call` whose type is `task(result)`: the
 * callee runs until its first suspension and the call yields the task. `await` of a
 * task suspends the awaiting function until the task settles. The expressions below
 * are the primitive tasks and the operations on tasks.
 */

import type { Span } from "../support/span.ts";
import type { HirExpr, HirExprBase } from "./nodes.ts";

export type TaskExpr =
  | TaskFramesExpr
  | TaskAfterExpr
  | TaskUntilExpr
  | TaskJoinExpr
  | TaskAllExpr
  | TaskAnyExpr
  | TaskCancelExpr
  | TaskAnimateExpr
  | TaskJumpExpr;

/** `frames(count)`: settles after `count` frames, at least one. Type `task(unit)`. */
export interface TaskFramesExpr extends HirExprBase {
  readonly kind: "task.frames";
  readonly count: HirExpr;
}

/** `after(ms)`: settles at the first frame whose clock is at or past now + `ms`. Type `task(unit)`. */
export interface TaskAfterExpr extends HirExprBase {
  readonly kind: "task.after";
  readonly ms: HirExpr;
}

/** `until(predicate)`: settles at the first frame boundary where the predicate holds. Type `task(unit)`. */
export interface TaskUntilExpr extends HirExprBase {
  readonly kind: "task.until";
  readonly predicate: HirExpr;
}

/** `join(task)`: settles when `task` does, with `{ kind: "done", value }` or `{ kind: "cancelled" }`. */
export interface TaskJoinExpr extends HirExprBase {
  readonly kind: "task.join";
  readonly task: HirExpr;
}

/** `all([a, b, …])`: settles when every member has; the result is the tuple of results. */
export interface TaskAllExpr extends HirExprBase {
  readonly kind: "task.all";
  readonly members: readonly HirExpr[];
}

/** `any([a, b, …])`: settles with the first member to settle; a tie goes to the lower index. */
export interface TaskAnyExpr extends HirExprBase {
  readonly kind: "task.any";
  readonly members: readonly HirExpr[];
}

/** `cancel(fn)`: cancels the live task of an async function. `target` is a function value. Type `unit`. */
export interface TaskCancelExpr extends HirExprBase {
  readonly kind: "task.cancel";
  readonly target: HirExpr;
}

export interface TaskAnimateOptions {
  readonly duration: HirExpr | null;
  readonly easing: HirExpr | null;
  readonly delay: HirExpr | null;
  readonly span: Span;
}

/**
 * `animate(node, prop, to, options?)`: starts a tween of one animatable property.
 * Type `task(AnimationResult)`, where the result is the enum `"ended" | "replaced" | "dropped"`.
 */
export interface TaskAnimateExpr extends HirExprBase {
  readonly kind: "task.animate";
  readonly node: HirExpr;
  /** A key of the animatable property table. */
  readonly prop: string;
  readonly to: HirExpr;
  readonly options: TaskAnimateOptions | null;
}

/** `jump(node, prop, value)`: sets an animatable property with no tween. Type `unit`. */
export interface TaskJumpExpr extends HirExprBase {
  readonly kind: "task.jump";
  readonly node: HirExpr;
  readonly prop: string;
  readonly value: HirExpr;
}
