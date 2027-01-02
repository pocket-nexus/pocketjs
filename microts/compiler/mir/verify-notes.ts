// The notes of the phase "built": nodes.ts says what they mean.

import type { NoteId } from "../support/ids.ts";
import type { MirFn } from "./nodes.ts";
import { makesOf } from "./notes.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

/** Whether notes exist at the phase, and each mark has a statement that gives its note an object. */
export function checkNotes(cx: VerifyContext): void {
  const { program } = cx;
  const shared = new Set<NoteId>();
  const owners = new Map<NoteId, MirFn>();
  for (const fn of program.fns) {
    if (fn.body === null) continue;
    forEachStmt(fn.body, (stmt) => {
      if (stmt.kind !== "note") return;
      if (stmt.shared) shared.add(stmt.id);
      const owner = owners.get(stmt.id) ?? fn;
      owners.set(stmt.id, owner);
      if (!stmt.shared && owner !== fn) cx.report("note", `the note @${stmt.id} belongs to "${owner.name}"`, fn, stmt);
    });
  }
  for (const fn of program.fns) {
    if (fn.body === null) continue;
    forEachStmt(fn.body, (stmt) => {
      const value = rvalueOf(stmt);
      const makes = value === null ? undefined : makesOf(value);
      let found = stmt.kind === "note" || makes !== undefined;
      const known = (note: NoteId): void => {
        if (!shared.has(note) && owners.get(note) !== fn) cx.report("note", `no statement gives the note @${note} an object`, fn, stmt);
      };
      if (makes?.kind === "same" || makes?.kind === "content") known(makes.note);
      forEachPlace(stmt, fn, ({ of, proj }) => {
        if (of === undefined) return;
        found = true;
        known(of.note);
        if (!Number.isInteger(of.depth) || of.depth < 0 || of.depth > proj.length) cx.report("note", `a place with ${proj.length} projections has its object behind ${of.depth}`, fn, stmt);
      });
      if (found && program.phase !== "built") cx.report("phase-note", `a note in the phase ${program.phase}`, fn, stmt);
    });
  }
}
