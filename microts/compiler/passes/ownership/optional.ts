/**
 * Parameters that can be absent, as references that can be absent.
 *
 *   fn put(text, outPresent: bool, out: &mut Out)      fn put(text, out: &mut ?Out?)
 *   fn sizeOf(s: &Style?null)                          fn sizeOf(s: &?Style?null)
 *
 * A parameter that the callee writes comes as a flag and a place, so a caller without an object
 * makes one to have a place: see optional-writes.ts. A reference to an option asks a caller that
 * has an object for an option around a copy of it: see optional-reads.ts.
 *
 * The step runs on the finished form of every function. What a function does to a parameter and
 * to the state is the same in both forms, so no other decision of the pass depends on it.
 */

import type { FnId } from "../../support/ids.ts";
import { rv } from "../../mir/construct.ts";
import type { MirStmt, Operand } from "../../mir/nodes.ts";
import { rvalueOf } from "../../mir/visit.ts";
import { type Body, bodyOf, type OwnershipContext } from "./context.ts";
import { statements } from "./edit.ts";
import { lendOptional } from "./optional-reads.ts";
import { joinPresence } from "./optional-writes.ts";
import { isCalledOnly, namedOutsideCalls } from "./params.ts";

export function makeOptional(cx: OwnershipContext): void {
  joinPresence(cx, callsIn(cx));
  lendOptional(cx, callsIn(cx));
}

/** A call in the program. */
export interface CallSite {
  readonly body: Body;
  readonly stmt: MirStmt;
}

/** The functions whose signature the pass can change, and who calls each. */
export interface Calls {
  readonly free: readonly Body[];
  of(id: FnId): readonly CallSite[];
}

function callsIn(cx: OwnershipContext): Calls {
  const sites = new Map<FnId, CallSite[]>();
  const fixed = namedOutsideCalls(cx.program);
  const free: Body[] = [];
  for (const fn of cx.program.fns) {
    const body = bodyOf(fn);
    if (body === null) continue;
    if (isCalledOnly(fn.role) && !fixed.has(fn.id)) free.push(body);
    for (const stmt of statements(body.block)) {
      cx.work.count(1);
      const value = rvalueOf(stmt);
      if (value?.kind !== "call") continue;
      const known = sites.get(value.fn);
      if (known === undefined) sites.set(value.fn, [{ body, stmt }]);
      else known.push({ body, stmt });
    }
  }
  return { free, of: (id) => sites.get(id) ?? [] };
}

/** For a statement that calls a function. */
export function argsOf(stmt: MirStmt): readonly Operand[] {
  const value = rvalueOf(stmt);
  return value?.kind === "call" ? value.args : [];
}

export function setArgs(stmt: MirStmt, args: readonly Operand[]): void {
  if ((stmt.kind === "let" || stmt.kind === "assign" || stmt.kind === "eval") && stmt.value?.kind === "call") stmt.value = rv.call(stmt.value.fn, args);
}

/**
 * Members of a set that stand together: with one of them that is not fit, all that are joined
 * to it are not. Returns the groups without such a member.
 */
export function groupsOf<T>(items: readonly T[], isFit: (item: T) => boolean, joined: (item: T) => readonly T[]): readonly (readonly T[])[] {
  const near = new Map<T, Set<T>>(items.map((item) => [item, new Set()]));
  for (const item of items) {
    for (const other of joined(item)) {
      near.get(item)?.add(other);
      near.get(other)?.add(item);
    }
  }
  const seen = new Set<T>();
  return items.flatMap((item) => {
    if (seen.has(item)) return [];
    const group = new Set([item]);
    // The iteration reaches the members that are added while it runs.
    for (const at of group) for (const other of near.get(at) ?? []) group.add(other);
    for (const member of group) seen.add(member);
    return [...group].every(isFit) ? [[...group]] : [];
  });
}
