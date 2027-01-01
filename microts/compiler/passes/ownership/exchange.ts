/**
 * A place that is read and then stored to by the next statement gives its value away at
 * the moment it gets the new one: `let v = P; P = V` is `let n = V; let v = replace P, n`.
 * This is for types without a default value, which `take` cannot move out of a place.
 */

import { unreachable } from "../../support/assert.ts";
import type { MirLocalId } from "../../support/ids.ts";
import { op, rv } from "../../mir/construct.ts";
import { samePlace } from "../../mir/dataflow-places.ts";
import type { MirFn, MirStmt, Rvalue } from "../../mir/nodes.ts";
import { forEachNestedBlock, forEachPlace } from "../../mir/visit.ts";
import { type Body, localPlace, type OwnershipContext } from "./context.ts";
import { letValue } from "./edit.ts";

export function exchangeValues(cx: OwnershipContext, { fn, block }: Body): void {
  for (const [i, stmt] of block.stmts.entries()) {
    forEachNestedBlock(stmt, (nested) => exchangeValues(cx, { fn, block: nested }));
    const next = block.stmts[i + 1];
    if (stmt.kind !== "let" || stmt.value?.kind !== "use" || stmt.value.value.kind === "const" || next?.kind !== "assign") continue;
    const { place } = stmt.value.value;
    if (cx.copyable(place.ty) || cx.defaultable(place.ty) || !samePlace(place, next.place)) continue;
    if (!isPure(next.value) || usesLocal(fn, next, stmt.local)) continue;
    const stored = letValue(fn, "next", place.ty, next.value, next.span);
    stmt.value = rv.replace(place, op.read(localPlace(fn, stored.local)));
    block.stmts.splice(i, 2, stored, stmt);
  }
}

/** The value depends on nothing the program does in between, and its evaluation shows nowhere. */
function isPure(value: Rvalue): boolean {
  switch (value.kind) {
    case "use":
    case "aggregate":
    case "array":
      return true;
    case "unary":
    case "binary":
    case "cast":
    case "call":
    case "rt":
    case "await":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return false;
    default:
      return unreachable(value, "rvalue");
  }
}

function usesLocal(fn: MirFn, stmt: MirStmt, local: MirLocalId): boolean {
  let found = false;
  forEachPlace(stmt, fn, ({ base }) => void (found ||= base.kind === "local" && base.local === local));
  return found;
}
