// What the host reaches through the exports of the entry module.
//
// A function has no representation the host knows, so an export whose type holds one is left
// out of the export table: the program alone uses it.

import type { HirFnDef, HirProgram } from "../hir/nodes.ts";
import type { TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";

/** Whether the host can hold a value of the type: no part of it is a function. */
export function isHostData(types: TypeInterner, ty: TyId): boolean {
  for (const part of types.reachable(ty)) if (types.get(part).kind === "fn") return false;
  return true;
}

/** Whether the host can call the function once it is exported. */
export function isHostCallable({ locals }: HirProgram, types: TypeInterner, { params, ret }: HirFnDef): boolean {
  return isHostData(types, ret) && params.every(({ local }) => isHostData(types, locals.get(local).ty));
}
