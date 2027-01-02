// The cells whose value has one writer: the link of a unit, which its setup fills, and a
// memo or computed cell, which holds what its reaction computed.

import type { CellDef, MirBlock, MirFn, Place } from "./nodes.ts";
import { implicitWrites } from "./verify-args.ts";
import { writes } from "./verify-reach.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt } from "./walk.ts";

export function checkCellWrites(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const { units } = cx.program;
  forEachStmt(body, (stmt) => {
    const check = (place: Place) => {
      for (const cell of cellsIn(cx, place)) {
        if (cell.kind.kind === "link" && units.get(cell.unit).setup !== fn.id) {
          cx.report("link-write", `the link cell of the unit "${units.get(cell.unit).name}" is written outside its setup`, fn, stmt);
        }
      }
      const { base } = place;
      if (base.kind !== "cell" || base.access === "raw") return;
      const { kind, name } = cx.program.cells.get(base.cell);
      if (kind.kind === "memo" || kind.kind === "computed") cx.report("not-writable", `the cell "${name}" holds a computed value: a write to it is raw`, fn, stmt);
    };
    forEachPlace(stmt, fn, (place, access) => {
      if (writes(access)) check(place);
    });
    for (const { place } of implicitWrites(cx.program, fn, stmt, cx.rtInfo)) check(place);
  });
}

/** The cell a place is in: its base, or the slot of a unit instance it goes through. */
function cellsIn({ program: { cells } }: VerifyContext, { base, proj }: Place): readonly CellDef[] {
  const slots = proj.flatMap((step) => (step.kind === "cell" ? [cells.get(step.cell)] : []));
  return base.kind === "cell" ? [cells.get(base.cell), ...slots] : slots;
}
