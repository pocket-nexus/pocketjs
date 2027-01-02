// The array a `forEach` or a `sortBy` runs over stays as it is while the body runs: the
// body of a loop writes it through a "mut" item alone, and the body of a sort does not
// touch it. Both are compared with every place the body uses, after the reference locals
// are replaced by what they refer to, and with the state the called functions reach.

import type { MirLocalId } from "../support/ids.ts";
import type { MirBlock, MirFn, MirStmt, Place } from "./nodes.ts";
import { placesOverlap } from "./place.ts";
import { Referents, type Touch, touchesOf } from "./verify-reach.ts";
import { calleesOf } from "./verify-refs.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachStmt, rvalueOf } from "./walk.ts";

export function checkIterated(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const referents = new Referents(cx.program, fn);
  forEachStmt(body, (stmt) => {
    if (stmt.kind === "forEach") checkSource(cx, fn, referents, stmt);
    if (stmt.kind === "sortBy") checkTarget(cx, fn, referents, stmt);
  });
}

function checkSource(cx: VerifyContext, fn: MirFn, referents: Referents, loop: Extract<MirStmt, { readonly kind: "forEach" }>): void {
  const { source, item, body } = loop;
  if (fn.locals.get(item).binding === "mut" && source.kind !== "read" && source.kind !== "borrowMut") {
    cx.report("loop-source", `a loop over mutable elements of ${source.kind === "const" ? "a constant" : `an operand with the mode ${source.kind}`}`, fn, loop);
  }
  // A loop over an array of its own, moved or copied, does not read the place again.
  if (source.kind !== "read" && source.kind !== "borrow" && source.kind !== "borrowMut") return;
  const found = reachedIn(cx, fn, referents, source.place, body, [item], (touch) => touch.writes);
  for (const stmt of found) cx.report("loop-source", "the body of a loop writes the array it runs over", fn, stmt);
}

function checkTarget(cx: VerifyContext, fn: MirFn, referents: Referents, sort: Extract<MirStmt, { readonly kind: "sortBy" }>): void {
  const found = reachedIn(cx, fn, referents, sort.target, sort.body, [sort.a, sort.b], () => true);
  for (const stmt of found) cx.report("sort-target", "the body of a sort reaches the array that is sorted", fn, stmt);
}

/** The statements of the body with a touch that counts at the place or a part of it, other than through the locals `except`. */
function reachedIn(
  cx: VerifyContext,
  fn: MirFn,
  referents: Referents,
  place: Place,
  body: MirBlock,
  except: readonly MirLocalId[],
  counts: (touch: Touch) => boolean,
): readonly MirStmt[] {
  const array = referents.resolve(place) ?? place;
  const elements = new Set(except);
  const found: MirStmt[] = [];
  // In the phase "owned" the array is lent to the loop, and an argument to the callee as a whole.
  const isLentWhole = cx.program.phase === "owned";
  forEachStmt(body, (stmt) => {
    const value = rvalueOf(stmt);
    const called = array.base.kind === "local" || array.base.kind === "static" || value === null ? [] : calleesOf(value);
    const meets = (touch: Touch) => {
      if (!counts(touch)) return false;
      const target = referents.resolve(touch.place, elements);
      return target !== null && placesOverlap(target, array);
    };
    const reaches = (isLentWhole ? touchesOf(cx.program, fn, stmt, cx.rtInfo) : cx.calls.at(fn, stmt)).some(meets) || called.some((callee) => cx.calls.of(callee).some((touch) => counts(touch) && placesOverlap(touch.place, array)));
    if (reaches) found.push(stmt);
  });
  return found;
}
