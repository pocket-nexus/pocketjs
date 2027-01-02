// What the initialisation analysis decides: reads before a value, writes to what is not
// mutable, and blocks that end without a result.

import type { MirLocalId } from "../support/ids.ts";
import type { MirBlock, MirFn, MirStmt, Place } from "./nodes.ts";
import { implicitWrites } from "./verify-args.ts";
import { definiteInit } from "./verify-init.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt, lateBindingOf } from "./walk.ts";

export function checkFlow(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const { uninitialised, overwrites, openSorts, endReachable } = definiteInit(fn);
  for (const { local, stmt } of uninitialised) {
    cx.report("uninitialized-local", `the local _${local} has no value on some path to this use`, fn, stmt);
  }
  for (const stmt of openSorts) cx.report("sort-result", "the body of a sort ends without a result on some path", fn, stmt);
  if (endReachable && fn.ret !== cx.types.unit) cx.report("missing-return", `the end of a function that returns ${cx.show(fn.ret)} is reachable`, fn);
  for (const { local, stmt } of overwrites) {
    if (lateBindingOf(stmt) !== null && fn.locals.get(local).binding === "ref") cx.report("ref-bound-once", `the reference local _${local} names a place already on some path to this binding`, fn, stmt);
  }
  checkWrites(cx, fn, body, new Set(overwrites.map((use) => use.stmt)));
}

function checkWrites(cx: VerifyContext, fn: MirFn, body: MirBlock, overwrites: ReadonlySet<MirStmt>): void {
  const counters = new Set<MirLocalId>();
  forEachStmt(body, (stmt) => {
    if (stmt.kind === "forRange") counters.add(stmt.local);
  });
  const check = ({ base }: Place, stmt: MirStmt) => {
    if (base.kind === "local" && counters.has(base.local)) cx.report("range-variable", `the body of a range loop writes its variable _${base.local}`, fn, stmt);
    else {
      const problem = writeProblem(fn, base);
      if (problem !== null) cx.report("not-writable", problem, fn, stmt);
    }
  };
  forEachStmt(body, (stmt) => {
    forEachPlace(stmt, fn, (place, access) => {
      if (access !== "write" && access !== "readWrite" && access !== "borrowMut") return;
      // The assignment that gives an immutable local its only value is not a mutation.
      const { base } = place;
      const initialises = access === "write" && base.kind === "local" && fn.locals.get(base.local).binding === "value" && place.proj.length === 0 && !overwrites.has(stmt);
      if (!initialises) check(place, stmt);
    });
    for (const { place } of implicitWrites(cx.program, fn, stmt, cx.rtInfo)) check(place, stmt);
  });
}

/** Why nothing below the base can be written; null when it can. */
function writeProblem(fn: MirFn, base: Place["base"]): string | null {
  if (base.kind === "static") return "a static is not writable";
  if (base.kind !== "local") return null;
  const { mutable, binding } = fn.locals.get(base.local);
  if (binding === "ref") return `the local _${base.local} is a shared reference`;
  return binding === "mut" || mutable ? null : `the local _${base.local} is not mutable`;
}
