// The notes of the phase "built": nodes.ts says what they mean. Here they are dropped.

import { bug } from "../support/assert.ts";
import type { MirBlock, MirFn, MirProgram, Place, Rvalue } from "./nodes.ts";
import { forEachPlace, forEachStmt, mapPlaces, mapRvalues, rewriteBlock, rvalueOf } from "./visit.ts";

/** Removes every note. A program that was lowered without them is not changed. */
export function dropNotes(program: MirProgram): void {
  for (const fn of program.fns) if (fn.body !== null && hasNotes(fn, fn.body)) dropFromBody(fn, fn.body);
}

function dropFromBody(fn: MirFn, body: MirBlock): void {
  rewriteBlock(body, (stmt) => {
    if (stmt.kind === "note") return null;
    mapPlaces(stmt, fn, withoutNote);
    mapRvalues(stmt, withoutMakes);
    return stmt;
  });
}

function hasNotes(fn: MirFn, body: MirBlock): boolean {
  let found = false;
  forEachStmt(body, (stmt) => {
    const value = rvalueOf(stmt);
    found ||= stmt.kind === "note" || (value !== null && makesOf(value) !== undefined);
    if (!found) forEachPlace(stmt, fn, ({ of }) => void (found ||= of !== undefined));
  });
  return found;
}

/** What an rvalue says about the objects it makes. */
export function makesOf(value: Rvalue): Extract<Rvalue, { readonly kind: "use" }>["makes"] {
  return value.kind === "use" || value.kind === "aggregate" || value.kind === "rt" ? value.makes : undefined;
}

function withoutNote(place: Place): Place {
  const { of, ...plain } = place;
  return of === undefined ? place : plain;
}

function withoutMakes(value: Rvalue): Rvalue {
  if (value.kind !== "use" && value.kind !== "aggregate" && value.kind !== "rt") return value;
  const { makes: _, ...plain } = value;
  return plain;
}

/** For a pass that meets a note: they end with the phase "built". */
export function noteLeft(): never {
  return bug("a note is left behind the phase built");
}
