/**
 * The borrow rules. A reference is in use until the last use of it or of one derived from
 * it, and a loop holds its array until it is left. An access through a reference is none
 * against it.
 */

import { unreachable } from "../support/assert.ts";
import type { MirLocalId } from "../support/ids.ts";
import type { MirStmt, Place } from "./nodes.ts";
import type { OwnedContext } from "./verify-owned-report.ts";
import { handedOver, type OwnedNames, passedOperands } from "./verify-owned-names.ts";
import { forEachDeclaredLocal, forEachPlace, forEachStmt, lateBindingOf, type PlaceAccess, rvalueOf } from "./walk.ts";

interface Access {
  readonly place: Place;
  readonly exclusive: boolean;
  /** The store of an assignment, which comes after every other access. */
  readonly stores: boolean;
}

export function checkBorrows(cx: OwnedContext, names: OwnedNames): void {
  const { fn, body } = names;
  forEachStmt(body, (stmt) => {
    const accesses: Access[] = [];
    forEachPlace(stmt, fn, (place, access) => {
      // A reference local that is bound is a variable: what it named or names is not used.
      if (access === "name") return;
      accesses.push({ place, exclusive: isExclusive(cx, names, stmt, access), stores: stmt.kind === "assign" && place === stmt.place });
    });
    checkLive(cx, names, stmt, accesses);
    checkTogether(cx, names, stmt, accesses);
  });
}

function isExclusive(cx: OwnedContext, { fn }: OwnedNames, stmt: MirStmt, access: PlaceAccess): boolean {
  switch (access) {
    case "read":
    case "borrow":
    case "name":
      return false;
    case "move":
    case "write":
    case "readWrite":
    case "borrowMut":
      return true;
    case "bind": {
      let moves = false;
      forEachDeclaredLocal(stmt, (local) => void (moves ||= fn.locals.get(local).binding === "value" && !cx.isCopy(fn.locals.get(local).ty)));
      return moves;
    }
    default:
      return unreachable(access, "place access");
  }
}

function checkLive(cx: OwnedContext, names: OwnedNames, stmt: MirStmt, accesses: readonly Access[]): void {
  const made = new Set<MirLocalId>();
  forEachDeclaredLocal(stmt, (local) => made.add(local));
  const bound = lateBindingOf(stmt);
  if (bound !== null) made.add(bound.local);
  const handed = handedOver(cx.program, stmt);
  for (const live of names.liveAt(stmt)) {
    if (made.has(live)) continue;
    const exclusive = names.isExclusive(live);
    const against = accesses.find((access) => (access.exclusive || exclusive) && isAgainst(names, access.place, live, stmt));
    if (against !== undefined) cx.report("owned-live-reference", `the reference _${live} is in use and borrows what the statement ${against.exclusive ? "takes for itself" : "reads"}`, names.fn, stmt);
    const taken = names.borrowedAt(live, stmt).some(({ base }) => {
      const mode = base.kind === "cap" ? handed.get(base.cap) : undefined;
      return mode === "exclusive" || (mode === "shared" && exclusive);
    });
    if (taken) cx.report("owned-live-reference", `the reference _${live} is in use and borrows from a capability the statement hands over`, names.fn, stmt);
  }
}

function isAgainst(names: OwnedNames, place: Place, local: MirLocalId, stmt: MirStmt): boolean {
  return !names.namesAt(place, stmt).includes(local) && names.clashWith(place, local, stmt);
}

/** The references among the operands are in use until the callee returns, and a reference an operand goes through until the operand is read. */
function checkTogether(cx: OwnedContext, names: OwnedNames, stmt: MirStmt, accesses: readonly Access[]): void {
  const { fn } = names;
  const value = rvalueOf(stmt);
  const passed = passedOperands(cx.program, value) ?? [];
  const lent = passed.flatMap(({ operand, mode }) => (operand.kind !== "const" && (operand.kind === "borrow" || operand.kind === "borrowMut") ? [{ place: operand.place, exclusive: mode === "mut" }] : []));
  const handed = handedOver(cx.program, stmt);

  lent.forEach((one, i) => {
    const other = lent.slice(i + 1).find(({ place, exclusive }) => (exclusive || one.exclusive) && names.clash(one.place, place, stmt));
    if (other !== undefined) cx.report("owned-operands", "two operands are references to overlapping places, and one of them is exclusive", fn, stmt);
  });
  for (const { place, exclusive } of accesses) {
    const isLent = lent.some((each) => each.place === place);
    // What is stored through a reference keeps it in use while the callee runs.
    const through = names.namesAt(place, stmt).some((local) => names.isExclusive(local));
    const stored = stmt.kind === "assign" && place === stmt.place;
    const meets = names.storagesAt(place, stmt).some(({ base }) => {
      const mode = base.kind === "cap" ? handed.get(base.cap) : undefined;
      return stored ? through && mode !== undefined : mode === "exclusive" || (mode === "shared" && (exclusive || through));
    });
    if (meets) cx.report("owned-operands", "an operand is in a capability the statement hands over", fn, stmt);
    const written = [...lent.filter((each) => each.exclusive).map((each) => each.place), ...(value?.kind === "replace" || value?.kind === "take" ? [value.place] : [])];
    const shut = !stored && !isLent && !written.includes(place) && written.some((each) => names.clash(each, place, stmt));
    if (shut) cx.report("owned-operands", "an operand reads what another one borrows for writing", fn, stmt);
  }
  const used = new Set(accesses.flatMap(({ place }) => names.namesAt(place, stmt)));
  for (const local of used) {
    const against = accesses.find((access) => !access.stores && (access.exclusive || names.isExclusive(local)) && isAgainst(names, access.place, local, stmt));
    if (against !== undefined) cx.report("owned-operands", `the statement uses the reference _${local} and, next to it, what it borrows`, fn, stmt);
  }
}
