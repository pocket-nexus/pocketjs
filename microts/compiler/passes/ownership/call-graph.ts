// Which functions of a program have to be looked at again when one of them changes.

import type { FnId } from "../../support/ids.ts";
import type { MirProgram } from "../../mir/nodes.ts";
import { calledFns } from "../../mir/visit.ts";

/** The functions that call each function, itself included when it does. */
export function callersIn(program: MirProgram): (fn: FnId) => readonly FnId[] {
  const callers = new Map<FnId, FnId[]>();
  for (const { id } of program.fns) {
    for (const callee of calledFns(program.fns.get(id))) {
      const known = callers.get(callee);
      if (known === undefined) callers.set(callee, [id]);
      else known.push(id);
    }
  }
  return (fn) => callers.get(fn) ?? [];
}
