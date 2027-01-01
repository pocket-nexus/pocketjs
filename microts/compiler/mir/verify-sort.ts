// The statement `sortBy`. Its body is a comparison that runs any number of times while
// the elements of the target are in no defined order.

import { unreachable } from "../support/assert.ts";
import type { LabelId, TyId } from "../support/ids.ts";
import { isNumeric } from "../types/ty.ts";
import type { MirBlock, MirFn, MirStmt } from "./nodes.ts";
import { placesOverlap } from "./place.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt } from "./walk.ts";

/** Whether the body can end without a result is a question of `definiteInit`. */
export function checkSort(cx: VerifyContext, fn: MirFn, stmt: Extract<MirStmt, { readonly kind: "sortBy" }>): void {
  const { target, body } = stmt;
  const bad = (message: string) => cx.report("sort-type", message, fn, stmt);
  const elem = sortedElement(cx, target.ty);
  if (elem === undefined) bad(`a sort of ${cx.show(target.ty)}, which is neither an array nor a capacity buffer`);
  for (const local of [stmt.a, stmt.b]) {
    const { ty, binding } = fn.locals.get(local);
    if (binding !== "ref") bad(`the element _${local} has the binding "${binding}"`);
    if (elem !== undefined && ty !== elem) bad(`the element _${local} has the type ${cx.show(ty)}, not ${cx.show(elem)}`);
  }
  const result = fn.locals.get(stmt.result).ty;
  if (!isNumeric(cx.types.get(result))) bad(`the result of a comparison has the type ${cx.show(result)}, which is not numeric`);

  forEachStmt(body, (inner) => {
    let overlaps = false;
    forEachPlace(inner, fn, (place) => (overlaps ||= placesOverlap(place, target)));
    if (overlaps) cx.report("sort-target", "the body of a sort reaches the array that is sorted", fn, inner);
  });
  for (const jump of jumpsOut(body)) cx.report("sort-result", `a ${jump.kind} leaves the body of a sort`, fn, jump);
}

/** The element type of what a sort accepts. The elements of a fixed array are not sorted in place. */
function sortedElement({ types }: VerifyContext, id: TyId): TyId | undefined {
  return types.get(id).kind === "fixed" ? undefined : types.elementType(id);
}

/** Jumps to a label outside the block, and returns. */
function jumpsOut(body: MirBlock): readonly MirStmt[] {
  const inside = new Set<LabelId>();
  const jumps: MirStmt[] = [];
  forEachStmt(body, (stmt) => {
    switch (stmt.kind) {
      case "loop":
      case "forRange":
      case "forEach":
        inside.add(stmt.label);
        return;
      case "block":
        if (stmt.label !== null) inside.add(stmt.label);
        return;
      // A label is declared by a statement around the jump, which the walk visits first.
      case "break":
      case "continue":
        if (!inside.has(stmt.label)) jumps.push(stmt);
        return;
      case "return":
        jumps.push(stmt);
        return;
      case "let":
      case "assign":
      case "eval":
      case "if":
      case "match":
      case "unwrap":
      case "sortBy":
      case "trap":
        return;
      default:
        return unreachable(stmt, "statement");
    }
  });
  return jumps;
}
