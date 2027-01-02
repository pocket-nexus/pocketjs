/**
 * The ownership pass: from "repr-selected" to "owned". It decides for every value
 * whether it is lent, moved, taken out of its storage or copied, so that each statement
 * is one the borrow checker of Rust accepts. What the program does stays the same.
 *
 * In this order:
 * 1. swap.ts         two elements that change places, in one operation
 *    normalise.ts    one form for aliases, loops and the payloads of a match
 *    cursors.ts      locals that are references to one place after another
 * 2. params.ts       which parameters are passed by value, and which of these references stay
 * and for each function, those step 4 adds included:
 * 3. given.ts        arguments for writing the caller does not need back, passed by value
 *    own.ts          references that take ownership of a value nobody else needs
 *    ahead.ts        parts that are read before their value is given away
 *    split.ts        objects that are built for their parts, which are references then
 * 4. calls.ts        conflicts among the arguments and the capabilities of a call
 * 5. references.ts   references the borrow rules do not allow, replaced by their place
 * 6. modes.ts        the mode of every operand
 * 7. payload.ts      downcasts, replaced by `unwrap`
 * and last:
 * 8. returns.ts      results that are references
 *    branches.ts     values that are copied on one path or another and only read after it
 *    bindings.ts     exclusive references that nothing writes through, made shared
 */

import { computeEffects } from "../../analysis/effects.ts";
import type { MirProgram } from "../../mir/nodes.ts";
import type { FnId } from "../../support/ids.ts";
import { advancePhase, expectPhase } from "../lower-tasks.ts";
import type { PassContext } from "../pass-context.ts";
import { compactLocals } from "../simplify-locals.ts";
import { readAhead } from "./ahead.ts";
import { weakenReferences } from "./bindings.ts";
import { lendPerPath } from "./branches.ts";
import { separateArguments, Separations } from "./calls.ts";
import { bodyOf, OwnershipContext, PASS } from "./context.ts";
import { cursorsIn } from "./cursors.ts";
import { markMutable } from "./edit.ts";
import { CallEffects } from "./effects.ts";
import { Flows } from "./flows.ts";
import { Giver } from "./given.ts";
import { dropUnusedElements } from "./loops.ts";
import { chooseModes } from "./modes.ts";
import { makeOptional } from "./optional.ts";
import { normalise } from "./normalise.ts";
import { takeOwnership } from "./own.ts";
import { chooseParams } from "./params.ts";
import { unwrapPayloads } from "./payload.ts";
import { Projector } from "./project.ts";
import { releaseValues, resolveReferences } from "./references.ts";
import { returnReferences } from "./returns.ts";
import { Specialiser } from "./specialise.ts";
import { splitObjects } from "./split.ts";
import { swapElements } from "./swap.ts";

export { type CloneSite, cloneReport, clonesOf } from "./report.ts";

export interface OwnershipStatistics {
  /**
   * The statements and the entries of states the analyses of the pass have visited. The time
   * it takes is in proportion to them, and they to the size of the program.
   */
  readonly steps: number;
  /** For each function with a body, how often its arguments were separated and its references resolved. */
  readonly rounds: ReadonlyMap<FnId, number>;
}

export function assignOwnership(program: MirProgram, { types, optionalReferences = false }: PassContext): OwnershipStatistics {
  expectPhase(program, "repr-selected", PASS);
  computeEffects(program);
  const cx = new OwnershipContext(program, types);
  const effects = new CallEffects(cx);
  const specialiser = new Specialiser(cx, effects);
  const projector = new Projector(cx, specialiser);
  const giver = new Giver(cx, effects, specialiser);
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body !== null) swapElements(cx, body);
    effects.add(fn);
    specialiser.keep(fn);
  }
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body === null) continue;
    cx.setCursors(fn.id, cursorsIn(cx, body, effects));
    specialiser.keep(fn);
  }
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body !== null) normalise(cx, body, effects);
  }
  chooseParams(cx, effects, specialiser);
  const rounds = new Map<FnId, number>();
  // The iteration reaches the functions that are added while it runs.
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body === null) continue;
    const flows = new Flows(cx, body, effects);
    giver.giveArguments(body, flows);
    takeOwnership(cx, body, flows);
    readAhead(cx, body, flows);
    splitObjects(cx, body, flows, projector);
    // Two arguments that were parts of one reference are apart no more once they name their places.
    // A round that is followed by another one has taken a reference away. `separateArguments` adds
    // some for a call as long as the call has lost none, so the number of rounds is at most
    // that of the references, loops, binds and calls in the body, and one.
    const separations = new Separations();
    let count = 0;
    do {
      separateArguments(cx, body, flows, separations, specialiser, projector);
      count++;
    } while (resolveReferences(cx, flows) || releaseValues(cx, flows));
    rounds.set(fn.id, count);
    chooseModes(cx, body, flows);
    dropUnusedElements(cx, body);
    unwrapPayloads(cx, body);
  }
  // The lists say which capabilities a function has for reading alone.
  computeEffects(program);
  returnReferences(cx, effects);
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body !== null) lendPerPath(cx, body, effects);
  }
  if (optionalReferences) makeOptional(cx);
  for (const fn of program.fns) {
    const body = bodyOf(fn);
    if (body !== null) weakenReferences(cx, body);
    markMutable(fn);
    program.fns.set(fn.id, compactLocals(fn));
  }
  computeEffects(program);
  advancePhase(program, "owned", PASS);
  return { steps: cx.work.steps, rounds };
}
