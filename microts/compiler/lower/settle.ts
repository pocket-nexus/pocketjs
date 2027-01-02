// Mutability of the locals of finished bodies. The lowering of a statement does not know
// whether a later one writes a local, so the flag is derived once every body is complete:
// a value local is mutable when it is assigned after it has a value, or written below its
// root or through a "mut" operand.

import { implicitWrites } from "../mir/verify-args.ts";
import type { MirFn, MirProgram, MirStmt, Place } from "../mir/nodes.ts";
import { rtOpInfo } from "../mir/rtops.ts";
import { definiteInit } from "../mir/verify.ts";
import { forEachPlace, forEachStmt } from "../mir/walk.ts";
import { unreachable } from "../support/assert.ts";
import type { MirLocalId } from "../support/ids.ts";

/** Sets `MirLocal.mutable` of every local of the program. */
export function settleMutability(program: MirProgram): void {
  for (const fn of program.fns) {
    const written = writtenLocals(program, fn);
    for (const [id, local] of fn.locals.entries()) local.mutable = local.binding === "value" && written.has(id);
  }
}

function writtenLocals(program: MirProgram, fn: MirFn): ReadonlySet<MirLocalId> {
  const written = new Set<MirLocalId>();
  if (fn.body === null) return written;
  const overwrites = new Set<MirStmt>(definiteInit(fn).overwrites.map(({ stmt }) => stmt));
  const add = ({ base }: Place) => {
    if (base.kind === "local") written.add(base.local);
  };
  forEachStmt(fn.body, (stmt) => {
    forEachPlace(stmt, fn, (place, access) => {
      switch (access) {
        case "write": {
          const initialises = place.base.kind === "local" && place.proj.length === 0 && !overwrites.has(stmt);
          if (!initialises) add(place);
          return;
        }
        case "readWrite":
        case "borrowMut":
          add(place);
          return;
        case "read":
        case "bind":
        case "move":
        case "borrow":
        case "name":
          return;
        default:
          return unreachable(access, "place access");
      }
    });
    for (const { place } of implicitWrites(program, fn, stmt, rtOpInfo)) add(place);
  });
  return written;
}
