// The uses of the two types that stand for unit instances. An `instance` is a reference
// to an instance of an unknown unit: only `unit.cast` takes one. The storage of an
// instance, `unitdata`, is lent and never read as a whole.

import type { MirFn, MirStmt, Operand, Place } from "./nodes.ts";
import { operandType } from "./place.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachOperand, forEachPlace, rvalueOf } from "./walk.ts";

export function checkHandles(cx: VerifyContext, fn: MirFn, stmt: MirStmt): void {
  const value = rvalueOf(stmt);
  if (value?.kind !== "rt" || value.op !== "unit.cast") {
    const instance = cx.types.instance();
    forEachOperand(stmt, (operand) => {
      if (operandType(operand) === instance) cx.report("instance-type", "an operand of the type instance is not that of unit.cast", fn, stmt);
    });
  }
  const lent = lentPlaces(cx, stmt);
  forEachPlace(stmt, fn, (place) => {
    if (cx.types.get(place.ty).kind === "unitdata" && !lent.has(place)) cx.report("unitdata-type", "the storage of a unit instance is used as a value", fn, stmt);
  });
}

/** The places a statement takes a reference to: the referent of a new local, and arguments for reference parameters. */
function lentPlaces({ program }: VerifyContext, stmt: MirStmt): ReadonlySet<Place> {
  const value = rvalueOf(stmt);
  if (value?.kind === "ref") return new Set([value.place]);
  if (value?.kind !== "call") return new Set();
  const { params, locals } = program.fns.get(value.fn);
  const lent = new Set<Place>();
  for (const [i, arg] of value.args.entries()) {
    const param = params[i];
    if (param !== undefined && locals.get(param).binding !== "value" && denotesPlace(arg)) lent.add(arg.place);
  }
  return lent;
}

function denotesPlace(operand: Operand): operand is Extract<Operand, { readonly kind: "read" | "borrow" | "borrowMut" }> {
  return operand.kind === "read" || operand.kind === "borrow" || operand.kind === "borrowMut";
}
