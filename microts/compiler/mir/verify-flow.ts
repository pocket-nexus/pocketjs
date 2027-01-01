// What the initialisation analysis decides: reads before a value, writes to what is not
// mutable, and functions that end without a result.

import type { MirBlock, MirFn, MirStmt, Place } from "./nodes.ts";
import { definiteInit } from "./verify-init.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

export function checkFlow(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const { uninitialised, overwrites, endReachable } = definiteInit(fn, { types: cx.types, nominal: cx.program.types });
  for (const { local, stmt } of uninitialised) {
    cx.report("uninitialized-local", `the local _${local} has no value on some path to this use`, fn, stmt);
  }
  if (endReachable && fn.ret !== cx.types.unit) cx.report("missing-return", `the end of a function that returns ${cx.show(fn.ret)} is reachable`, fn);
  checkWrites(cx, fn, body, new Set(overwrites.map((use) => use.stmt)));
}

function checkWrites(cx: VerifyContext, fn: MirFn, body: MirBlock, overwrites: ReadonlySet<MirStmt>): void {
  const bad = (place: Place, stmt: MirStmt) => {
    const { base } = place;
    const what = base.kind === "local" ? `the local _${base.local} is not mutable` : "a static is not writable";
    cx.report("not-writable", what, fn, stmt);
  };
  forEachStmt(body, (stmt) => {
    forEachPlace(stmt, (place, access) => {
      if (access !== "write" && access !== "borrowMut") return;
      // The assignment that gives an immutable local its only value is not a mutation.
      const initialises = access === "write" && place.base.kind === "local" && place.proj.length === 0 && !overwrites.has(stmt);
      if (!initialises && !isWritable(fn, place)) bad(place, stmt);
    });
    const source = writtenSource(fn, stmt);
    if (source !== null && !isWritable(fn, source)) bad(source, stmt);
    for (const place of writtenOperands(cx, stmt)) if (!isWritable(fn, place)) bad(place, stmt);
  });
}

/** The places a runtime operation writes, in the phases where the operand is a plain `read`. */
function writtenOperands(cx: VerifyContext, stmt: MirStmt): readonly Place[] {
  const value = rvalueOf(stmt);
  if (value?.kind !== "rt") return [];
  const { params, rest } = cx.rtInfo(value.op);
  return value.args.flatMap((arg, i) => (arg.kind === "read" && (params[i] ?? rest) === "mut" ? [arg.place] : []));
}

/** The source of a loop whose item is an exclusive reference: a write to the item changes it. */
export function writtenSource(fn: MirFn, stmt: MirStmt): Place | null {
  return stmt.kind === "forEach" && fn.locals.get(stmt.item).binding === "mut" ? stmt.source : null;
}

function isWritable(fn: MirFn, { base }: Place): boolean {
  if (base.kind === "static") return false;
  if (base.kind !== "local") return true;
  const { mutable, binding } = fn.locals.get(base.local);
  return binding === "mut" || (binding === "value" && mutable);
}
