/**
 * The ownership pass: from "repr-selected" to "owned". It decides for every value
 * whether it is lent, moved, taken out of its storage or copied, so that each statement
 * is one the borrow checker of Rust accepts. What the program does stays the same.
 *
 * In this order:
 * 1. normalise.ts    one form for aliases, loops and the payloads of a match
 * 2. params.ts       which parameters are passed by value
 * and for each function, those step 4 adds included:
 * 3. own.ts          references that take ownership of a value nobody else needs
 * 4. calls.ts        conflicts among the arguments and the capabilities of a call
 * 5. references.ts   references the borrow rules do not allow, replaced by their place
 * 6. modes.ts        the mode of every operand
 * 7. payload.ts      downcasts, replaced by `unwrap`
 * and last:
 * 8. returns.ts      results that are references
 */

import { computeEffects } from "../../analysis/effects.ts";
import type { MirFn, MirProgram } from "../../mir/nodes.ts";
import { forEachPlace, forEachStmt } from "../../mir/visit.ts";
import { advancePhase, expectPhase, type PassContext } from "../lower-tasks.ts";
import { compactLocals } from "../simplify-locals.ts";
import { separateArguments } from "./calls.ts";
import { bodyOf, OwnershipContext, PASS } from "./context.ts";
import { CallEffects } from "./effects.ts";
import { chooseModes } from "./modes.ts";
import { normalise } from "./normalise.ts";
import { takeOwnership } from "./own.ts";
import { chooseParams } from "./params.ts";
import { unwrapPayloads } from "./payload.ts";
import { releaseValues, resolveReferences } from "./references.ts";
import { returnReferences } from "./returns.ts";
import { Specialiser } from "./specialise.ts";

export { type CloneSite, cloneReport, clonesOf } from "./report.ts";

export function assignOwnership(program: MirProgram, { types }: PassContext): void {
  expectPhase(program, "repr-selected", PASS);
  computeEffects(program);
  const cx = new OwnershipContext(program, types);
  const effects = new CallEffects(cx);
  const specialiser = new Specialiser(cx, effects);
  for (const fn of program.fns) {
    effects.add(fn);
    specialiser.keep(fn);
  }
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body !== null) normalise(cx, body, effects);
  }
  chooseParams(cx, effects);
  // The iteration reaches the functions that are added while it runs.
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body === null) continue;
    takeOwnership(cx, body, effects);
    // Two arguments that were parts of one reference are apart no more once they name their places.
    do separateArguments(cx, body, effects, specialiser);
    while (resolveReferences(cx, body, effects) || releaseValues(cx, body, effects));
    chooseModes(cx, body, effects);
    unwrapPayloads(cx, body);
  }
  // The lists say which capabilities a function has for reading alone.
  computeEffects(program);
  returnReferences(cx, effects);
  for (const fn of program.fns) {
    markMutable(fn);
    program.fns.set(fn.id, compactLocals(fn));
  }
  computeEffects(program);
  advancePhase(program, "owned", PASS);
}

/** A local that is written after its declaration, or lent for writing. */
function markMutable(fn: MirFn): void {
  if (fn.body === null) return;
  forEachStmt(fn.body, (stmt) =>
    forEachPlace(stmt, fn, ({ base }, access) => {
      if (base.kind !== "local" || (access !== "write" && access !== "readWrite" && access !== "borrowMut")) return;
      const local = fn.locals.get(base.local);
      if (local.binding === "value") local.mutable = true;
    }),
  );
}
