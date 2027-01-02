/**
 * Loops.
 *
 * `continue` leaves a labelled block around the body, after which the rest of the round
 * runs: the step of a `for`, the condition of a `do`. The block exists only for a body that
 * has such a jump.
 *
 * **The copies of a `for` variable.** JavaScript gives each round its own copy of the
 * variables of the header, which only a closure can observe. A static or inline lambda runs
 * inside the round that made it, so it uses the one variable. An escaping closure stores the
 * value of the variable in its environment when it is created; the closure analysis has shown
 * that no code assigns that copy afterwards, except the closure itself. So the value in the
 * environment is the copy, and the loop needs no second variable.
 *
 * **Iteration over an array.** `for…of` reads the length before every round. `forEach` reads
 * it once, so it is used when the body neither changes the length nor writes an element
 * other than through the variable of the loop. Otherwise the loop counts.
 */

import type { HirBlock, HirDoWhileStmt, HirExpr, HirForOfStmt, HirForStmt, HirStmt, HirWhileStmt } from "../hir/nodes.ts";
import { decidedCondition } from "../hir/verify-flow.ts";
import { walkBlock } from "../hir/visit.ts";
import { op, proj, rv } from "../mir/construct.ts";
import type { Operand } from "../mir/nodes.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { LabelId } from "../support/ids.ts";
import { plainPlace, type Target, target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { lowerEffect, lowerExpr } from "./expr.ts";
import { anyElement } from "./intrinsics-args.ts";
import { hold } from "./notes.ts";
import { lengthOf, lowerObject } from "./place.ts";
import { not } from "./place-option.ts";
import { canWrite } from "./place-writes.ts";
import { lowerBlock, lowerStmt } from "./stmt.ts";
import { projectTarget, readTarget } from "./targets.ts";

export type LoopStmt = HirWhileStmt | HirDoWhileStmt | HirForStmt | HirForOfStmt;

/** `names` are the labels in front of the loop. */
export function lowerLoop(cx: FnCx, stmt: LoopStmt, names: readonly string[]): void {
  const { f } = cx;
  switch (stmt.kind) {
    case "while":
      if (decidedCondition(cx.shared.types, stmt.cond) === false) return lowerEffect(cx, stmt.cond);
      return f.loop((label) => {
        leaveUnless(cx, stmt.cond, label);
        round(cx, stmt.body, names, label);
      });
    case "doWhile":
      return f.loop((label) => {
        round(cx, stmt.body, names, label);
        leaveUnless(cx, stmt.cond, label);
      });
    case "for":
      return f.scope(() => {
        for (const init of stmt.init) lowerStmt(cx, init);
        if (stmt.cond !== null && decidedCondition(cx.shared.types, stmt.cond) === false) return lowerEffect(cx, stmt.cond);
        f.loop((label) => {
          if (stmt.cond !== null) leaveUnless(cx, stmt.cond, label);
          round(cx, stmt.body, names, label);
          if (stmt.step !== null && !cx.isLeftOut(stmt.step)) lowerEffect(cx, stmt.step);
        });
      });
    case "forOf":
      return forOf(cx, stmt, names);
    default:
      return unreachable(stmt, "loop");
  }
}

function leaveUnless(cx: FnCx, cond: HirExpr, label: LabelId): void {
  // No round comes to the condition of a `do`.
  if (cx.isLeftOut(cond)) return;
  const { f } = cx;
  const decided = decidedCondition(cx.shared.types, cond);
  if (decided !== null) {
    lowerEffect(cx, cond);
    return decided ? undefined : f.break_(label);
  }
  f.if_(not(cx, lowerExpr(cx, cond)), () => f.break_(label));
}

/** The body of one round. */
function round(cx: FnCx, body: HirBlock, names: readonly string[], loop: LabelId): void {
  const lower = (next: LabelId | null) => cx.withJump({ names, break: loop, continue: next, unlabelled: true }, () => lowerBlock(cx, body));
  if (continues(body, names)) cx.f.block(lower);
  else cx.f.scope(() => lower(null));
}

/** Whether the body has a `continue` that means its loop. */
function continues(body: HirBlock, names: readonly string[]): boolean {
  let found = false;
  let depth = 0;
  const isLoop = ({ kind }: HirStmt) => kind === "while" || kind === "doWhile" || kind === "for" || kind === "forOf";
  walkBlock(body, {
    enterStmt: (stmt) => {
      if (stmt.kind === "continue") found ||= stmt.label === null ? depth === 0 : names.includes(stmt.label);
      if (isLoop(stmt)) depth++;
    },
    leaveStmt: (stmt) => {
      if (isLoop(stmt)) depth--;
    },
  });
  return found;
}

// ------------------------------------------------------------------------------------
// for…of
// ------------------------------------------------------------------------------------

function forOf(cx: FnCx, stmt: HirForOfStmt, names: readonly string[]): void {
  const { types } = cx.shared;
  const source = lowerObject(cx, stmt.iterable);
  const array = types.get(source.ty);
  const elem = types.elementType(source.ty);
  // `[]` has the type of the empty tuple, or elements of type `never`: there is no round.
  if (elem === undefined ? array.kind === "tuple" : elem === types.never) return;
  const place = plainPlace(source);
  if (place !== null && !canWrite(cx, { block: stmt.body, own: stmt.binder, holdsElements: true }, source)) return overElements(cx, stmt, names, op.read(place));
  overPositions(cx, stmt, names, hold(cx, source));
}

/** A loop over an array the body leaves as it is. */
function overElements(cx: FnCx, { binder, body, span }: HirForOfStmt, names: readonly string[], source: Operand): void {
  const { f } = cx;
  const { alias, closures, program, tys, types } = cx.shared;
  if (source.kind === "const") return bug("an array is no constant");
  const { name, mutable } = program.locals.get(binder);
  const aliasing = alias.local(binder);
  const elem = types.elementType(source.place.ty) ?? bug("a loop over a value that is no array");
  const isPromoted = closures.isPromoted(binder);
  // A text that is only read stays in the array.
  const isLent = aliasing.kind === "alias" || (!tys.facts.copy(elem) && !tys.isAggregate(elem));
  const binding = aliasing.kind === "alias" && aliasing.written ? "mut" : isLent ? "ref" : "value";
  const item = f.newLocal(name, elem, { binding });
  const index = returnsPlace(cx, body) ? f.newLocal(`${name}Index`, types.i32) : null;
  const label = f.newLabel();
  // Without a position the place only answers which locations the item can share.
  const { base, proj: outer } = source.place;
  const position = index === null ? anyElement(source.place) : proj.index(f.read(index));
  if (aliasing.kind === "alias") cx.recordAlias(item, target({ base, proj: [...outer, position], ty: elem }));
  const block = f.collect(() => {
    if (isPromoted) f.assign(cx.shared.state.promoted(f, binder), rv.use(f.read(item)));
    else if (binding === "ref" && mutable && aliasing.kind === "owned") cx.declare(binder, rv.use(f.read(item)));
    else cx.bindOwn(binder, target(f.local(item)));
    round(cx, body, names, label);
  });
  f.push({ kind: "forEach", label, item, index, source, body: block, span });
}

/** Whether the body returns from a place function: such a result can be the position of the item. */
function returnsPlace(cx: FnCx, body: HirBlock): boolean {
  const { returnTarget: to } = cx;
  if (to.kind !== "function" || to.result.kind !== "place") return false;
  let found = false;
  walkBlock(body, {
    enterStmt: ({ kind }) => {
      found ||= kind === "return";
    },
  });
  return found;
}

/** A loop that reads the length before every round. The position moves on before the body runs. */
function overPositions(cx: FnCx, { binder, body }: HirForOfStmt, names: readonly string[], source: Target): void {
  const { f } = cx;
  const { alias, closures, program, types } = cx.shared;
  const aliasing = alias.local(binder);
  const { name } = program.locals.get(binder);
  const next = f.let(types.i32, rv.use(f.i32(0)), "next");
  f.loop((label) => {
    const index = cx.temp(types.i32, rv.use(f.read(next)), "index");
    f.if_(not(cx, cx.temp(types.bool, rv.binary("lt", index, lengthOf(cx, source, types.i32)))), () => f.break_(label));
    f.assign(f.local(next), rv.binary("add", index, f.i32(1)));
    const element = projectTarget(cx, source, proj.index(index));
    const place = plainPlace(element);
    if (closures.isPromoted(binder)) f.assign(cx.shared.state.promoted(f, binder), rv.use(readTarget(cx, element)));
    else if (aliasing.kind === "alias") cx.bind(binder, place === null ? hold(cx, element) : cx.alias(place, aliasing.written, name));
    else cx.declare(binder, rv.use(readTarget(cx, element)));
    round(cx, body, names, label);
  });
}
