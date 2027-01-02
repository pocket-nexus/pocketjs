/**
 * Removes the functions no call reaches. A call for which the ownership pass has made a
 * specialised function leaves the original behind, often without another caller.
 *
 * This is the one list of the roots. They are the functions the host and the runtime call,
 * which no body shows: those the tables of the program name. These are the entry table, the exports,
 * the setup and dispose functions of the units, the bodies of reactions, tasks and handlers,
 * the comparisons of cells and the functions of extern modules. From there on a function is
 * reached through the bodies that name it. That covers the lambdas of a closure class: the
 * dispatch function of the class names each of them, and a closure is called through it alone.
 * The value of a closure holds a variant and its captures and names no function, so the
 * lambdas of a class whose dispatch function nothing calls go, also where the value is made.
 */

import { unreachable } from "../support/assert.ts";
import { type FnId, IdMap, IndexVec } from "../support/ids.ts";
import type { CellKind, MirFn, MirProgram, MirWait, Rvalue } from "../mir/nodes.ts";
import { calledFns, forEachStmt, mapRvalues } from "../mir/visit.ts";

/** The functions that stay get the numbers of their new positions. */
export function removeUnreached(program: MirProgram): void {
  const reached = new Set<FnId>();
  mapTables(program, (fn) => {
    reached.add(fn);
    return fn;
  });
  // The iteration visits the callees that are added while it runs.
  for (const fn of reached) for (const callee of calledFns(program.fns.get(fn))) reached.add(callee);
  if (reached.size === program.fns.length) return;

  const kept = new IndexVec<FnId, MirFn>();
  const moved = new IdMap<FnId, FnId>();
  for (const [id, fn] of program.fns.entries()) {
    if (reached.has(id)) moved.set(id, kept.pushWith((position) => ({ ...fn, id: position })));
  }
  const rename = (fn: FnId) => moved.get(fn);
  for (const { body } of kept) if (body !== null) forEachStmt(body, (stmt) => mapRvalues(stmt, (value) => mapCallees(value, rename)));
  mapTables(program, rename);
  program.fns = kept;
}

type MapFn = (fn: FnId) => FnId;

/** Replaces every function a table names. */
function mapTables(program: MirProgram, map: MapFn): void {
  const { units, cells, reactions, tasks, handlers, externs, exports, entry } = program;
  const optional = (fn: FnId | null) => (fn === null ? null : map(fn));
  entry.init = map(entry.init);
  entry.unmount = optional(entry.unmount);
  entry.runReaction = optional(entry.runReaction);
  entry.runHandler = optional(entry.runHandler);
  entry.resumeTask = optional(entry.resumeTask);
  exports.forEach((each, i) => {
    if (each.kind === "fn") exports[i] = { ...each, fn: map(each.fn) };
  });
  for (const unit of units) {
    unit.setup = map(unit.setup);
    unit.dispose = map(unit.dispose);
  }
  for (const [id, cell] of cells.entries()) cells.set(id, { ...cell, kind: mapEquals(cell.kind, map) });
  for (const reaction of reactions) {
    reaction.body = map(reaction.body);
    reaction.refresh = optional(reaction.refresh);
  }
  for (const task of tasks) {
    task.fn = map(task.fn);
    task.resume = optional(task.resume);
  }
  for (const [id, handler] of handlers.entries()) handlers.set(id, { ...handler, fn: map(handler.fn) });
  for (const { fns } of externs) fns.forEach((fn, i) => void (fns[i] = map(fn)));
}

function mapEquals(kind: CellKind, map: MapFn): CellKind {
  if ((kind.kind !== "signal" && kind.kind !== "memo") || kind.equals.kind !== "fn") return kind;
  return { ...kind, equals: { kind: "fn", fn: map(kind.equals.fn) } };
}

/** Replaces every function an rvalue names: those of `calledFns`. */
function mapCallees(value: Rvalue, map: MapFn): Rvalue {
  switch (value.kind) {
    case "call":
      return { ...value, fn: map(value.fn) };
    case "await":
      return { ...value, wait: mapPredicates(value.wait, map) };
    case "rt":
      return value.statics.some(({ kind }) => kind === "fn") ? { ...value, statics: value.statics.map((arg) => (arg.kind === "fn" ? { ...arg, fn: map(arg.fn) } : arg)) } : value;
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return value;
    default:
      return unreachable(value, "rvalue");
  }
}

function mapPredicates(wait: MirWait, map: MapFn): MirWait {
  switch (wait.kind) {
    case "until":
      return { ...wait, fn: map(wait.fn) };
    case "all":
    case "any":
      return { ...wait, members: wait.members.map((member) => mapPredicates(member, map)) };
    case "frames":
    case "after":
    case "task":
    case "join":
    case "flush":
    case "animation":
    case "request":
      return wait;
    default:
      return unreachable(wait, "wait");
  }
}
