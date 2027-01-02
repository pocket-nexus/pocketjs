/**
 * The reactive lowering, for programs without reactions: every cell is plain storage.
 *
 * A place `cell(c @ instance, raw)` becomes `cap(s).unit(instance).cell(c)`, where `s` is
 * the capability of the unit that holds the cell. The instance operand moves unchanged:
 * the constant `singleton` for a unit with one instance, a local of type `unitref` for
 * any other. Both forms name the same storage, so nothing else in a body changes.
 *
 * Tracking, notification, refresh and scheduling are not implemented: a reaction, a cell
 * that is not plain and an access that is not raw are rejected.
 */

import { bug } from "../support/assert.ts";
import { base, proj } from "../mir/construct.ts";
import type { MirFn, MirProgram, Place } from "../mir/nodes.ts";
import type { CapId, UnitId } from "../support/ids.ts";
import { forEachStmt, mapPlaces, usedRtOps } from "../mir/visit.ts";
import { computeEffects } from "../analysis/effects.ts";
import { advancePhase, expectPhase, unsupported } from "./lower-tasks.ts";
import type { PassContext } from "./pass-context.ts";

const PASS = "lower-reactive";

export function lowerReactive(program: MirProgram, _context: PassContext): void {
  expectPhase(program, "view-lowered", PASS);
  for (const { name, role } of program.reactions) unsupported(PASS, `the ${role} reaction "${name}"`);
  for (const { name, kind } of program.cells) {
    if (kind.kind !== "plain") unsupported(PASS, `the ${kind.kind} cell "${name}"`);
  }
  for (const fn of program.fns) lowerCells(program, fn);
  computeEffects(program);
  advancePhase(program, "reactive-lowered", PASS);
}

function lowerCells(program: MirProgram, fn: MirFn): void {
  for (const op of usedRtOps(fn)) {
    if (op === "cell.notify" || op === "cell.track") unsupported(PASS, `the operation "${op}" in "${fn.name}"`);
  }
  if (fn.body === null) return;
  forEachStmt(fn.body, (stmt) => mapPlaces(stmt, fn, (place) => lowerPlace(program, fn, place)));
}

function lowerPlace(program: MirProgram, fn: MirFn, place: Place): Place {
  const from = place.base;
  if (from.kind !== "cell") return place;
  const { name, unit } = program.cells.get(from.cell);
  if (from.access !== "raw") unsupported(PASS, `the ${from.access} access to the cell "${name}" in "${fn.name}"`);
  return {
    base: base.cap(storageOf(program, unit)),
    proj: [proj.unit(from.instance), proj.cell(from.cell), ...place.proj],
    ty: place.ty,
  };
}

/** A unit is declared together with the capability for its storage. */
function storageOf({ caps, units }: MirProgram, unit: UnitId): CapId {
  const { name, cap } = units.get(unit);
  const { kind } = caps.get(cap);
  return kind.kind === "unit" && kind.unit === unit ? cap : bug(`the capability of the unit "${name}" is not its storage`, { pass: PASS });
}
