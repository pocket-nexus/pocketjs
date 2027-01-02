// A local is declared by exactly one statement or is a parameter. After statements are
// deleted, the table of locals lists some that nothing declares; here they go, and the
// others get the numbers of their new positions.

import { IdMap, IndexVec, type MirLocalId } from "../support/ids.ts";
import { assert, unreachable } from "../support/assert.ts";
import type { MatchBind, MirFn, MirLocal, MirStmt, Place } from "../mir/nodes.ts";
import { noteLeft } from "../mir/notes.ts";
import { forEachDeclaredLocal, forEachStmt, mapPlaces, rewriteBlock } from "../mir/visit.ts";

/** The function with a dense table of the locals it declares. The body of `fn` becomes its body and is not usable with `fn` any more. */
export function compactLocals(fn: MirFn): MirFn {
  const { body } = fn;
  if (body === null) return fn;
  const declared = new Set<MirLocalId>(fn.params);
  forEachStmt(body, (stmt) => forEachDeclaredLocal(stmt, (local) => declared.add(local)));
  if (declared.size === fn.locals.length) return fn;

  const locals = new IndexVec<MirLocalId, MirLocal>();
  const moved = new IdMap<MirLocalId, MirLocalId>();
  for (const [id, local] of fn.locals.entries()) {
    if (declared.has(id)) moved.set(id, locals.push(local));
  }
  const rename = (local: MirLocalId) => moved.get(local);
  rewriteBlock(body, (stmt) => {
    // The binds of a statement still have the numbers `fn` knows when its places are visited.
    mapPlaces(stmt, fn, (place) => renamePlace(place, rename));
    return renameDeclared(stmt, rename);
  });
  const { retRef } = fn;
  const renamed: MirFn = {
    ...fn,
    params: fn.params.map(rename),
    retRef: retRef?.kind === "param" ? { ...retRef, local: rename(retRef.local) } : retRef,
    locals,
  };
  assert(renamed.body === body, "the compacted function keeps its body");
  return renamed;
}

type Rename = (local: MirLocalId) => MirLocalId;

function renamePlace(place: Place, rename: Rename): Place {
  return place.base.kind === "local" ? { ...place, base: { kind: "local", local: rename(place.base.local) } } : place;
}

/** The statement with its declarations renamed; its blocks are the same objects. */
function renameDeclared(stmt: MirStmt, rename: Rename): MirStmt {
  const binds = (list: readonly MatchBind[]) => list.map(({ field, local }) => ({ field, local: rename(local) }));
  switch (stmt.kind) {
    case "let":
    case "forRange":
      return { ...stmt, local: rename(stmt.local) };
    case "forEach":
      return { ...stmt, item: rename(stmt.item), index: stmt.index === null ? null : rename(stmt.index) };
    case "sortBy":
      return { ...stmt, a: rename(stmt.a), b: rename(stmt.b), result: rename(stmt.result) };
    case "match":
      return { ...stmt, arms: stmt.arms.map((arm) => ({ ...arm, binds: binds(arm.binds) })) };
    case "unwrap":
      return { ...stmt, binds: binds(stmt.binds) };
    case "assign":
    case "eval":
    case "if":
    case "loop":
    case "block":
    case "break":
    case "continue":
    case "return":
    case "trap":
      return stmt;
    case "note":
      return noteLeft();
    default:
      return unreachable(stmt, "statement");
  }
}
