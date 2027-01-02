// The places inside a link or a nest. Both have a release of their own, so Rust moves
// nothing out of them: what leaves such a place is replaced by a hollow value.

import { bug, unreachable } from "../../support/assert.ts";
import type { MirLocalId, TyId } from "../../support/ids.ts";
import type { MatchBind, MirFn, MirStmt, Place } from "../../mir/nodes.ts";
import { bindsOf, forEachPlace } from "../../mir/walk.ts";
import type { EmitContext } from "./emit-context.ts";

/** The place is the content of a link or a nest of a variable, or a part of it. */
export function isHeld(cx: EmitContext, fn: MirFn, { base, proj }: Place): boolean {
  if (base.kind !== "local") return false;
  const { types, program } = cx;
  let id: TyId = fn.locals.get(base.local).ty;
  for (const step of proj) {
    const ty = types.get(id);
    switch (step.kind) {
      case "field": {
        const field = ty.kind === "object" ? program.types.structs.get(ty.shape).fields.find(({ name }) => name === step.name) : undefined;
        if (field === undefined) return bug(`no field "${step.name}"`, { pass: "emit-rust" });
        if (cx.links.storage(id, field).kind !== "plain") return true;
        id = field.ty;
        break;
      }
      case "tupleField":
        id = (ty.kind === "tuple" ? ty.elems[step.index] : undefined) ?? bug(`no element ${step.index}`, { pass: "emit-rust" });
        break;
      case "inner":
        id = ty.kind === "newtype" ? types.newtype(ty.def).base : bug("a projection into another type", { pass: "emit-rust" });
        break;
      case "index":
        id = types.elementType(id) ?? bug("an index into a value without elements", { pass: "emit-rust" });
        break;
      case "unit":
      case "cell":
      case "variant":
      case "variantField":
      case "some":
        // The emitter stops at these when it writes the place.
        return false;
      default:
        return unreachable(step, "projection");
    }
  }
  return false;
}

/** A pattern takes a part of the tested value that is no bitwise copy. */
export function takesPart(cx: EmitContext, fn: MirFn, binds: readonly MatchBind[]): boolean {
  return binds.some(({ local }) => {
    const { binding, ty } = fn.locals.get(local);
    return binding === "value" && !cx.copy(ty);
  });
}

/** The variables a statement moves a part out of that is in a link or a nest: each needs `mut`. */
export function emptiedLocals(cx: EmitContext, fn: MirFn, stmt: MirStmt): readonly MirLocalId[] {
  const emptied: MirLocalId[] = [];
  forEachPlace(stmt, fn, (place, access) => {
    const leaves = access === "move" ? !cx.copy(place.ty) : access === "bind" && (stmt.kind === "match" || stmt.kind === "unwrap") && takesPart(cx, fn, bindsOf(stmt));
    if (leaves && place.base.kind === "local" && isHeld(cx, fn, place)) emptied.push(place.base.local);
  });
  return emptied;
}
