// The copies the program makes, each with the reason it cannot do without.

import type { FnId, TyId } from "../../support/ids.ts";
import type { Span } from "../../support/span.ts";
import type { TypeInterner } from "../../types/interner.ts";
import type { CloneReason, MirProgram } from "../../mir/nodes.ts";
import { operandType } from "../../mir/place.ts";
import { printType } from "../../mir/print.ts";
import { forEachStmt, rvalueOf } from "../../mir/visit.ts";

export interface CloneSite {
  readonly fn: FnId;
  readonly span: Span;
  readonly ty: TyId;
  readonly reason: CloneReason;
}

/** Every copy of a program in the phase "owned", by function and in the order of the statements. */
export function clonesOf({ fns }: MirProgram): readonly CloneSite[] {
  const sites: CloneSite[] = [];
  for (const { id, body } of fns) {
    if (body === null) continue;
    forEachStmt(body, (stmt) => {
      const value = rvalueOf(stmt);
      if (value?.kind === "clone") sites.push({ fn: id, span: stmt.span, ty: operandType(value.value), reason: value.reason });
    });
  }
  return sites;
}

/** One line for each copy: the function, the position in the source, the type and the reason. */
export function cloneReport(program: MirProgram, types: TypeInterner): string {
  return clonesOf(program)
    .map(({ fn, span, ty, reason }) => `${program.fns.get(fn).name} ${span.file}:${span.start}-${span.end} ${printType(ty, program, types)} ${reason}\n`)
    .join("");
}
