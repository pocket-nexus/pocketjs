// What the builders of the sample programs share.

import { MirBuilder } from "../../../microts/compiler/mir/builder.ts";
import type { CapMode, MirProgram } from "../../../microts/compiler/mir/nodes.ts";
import type { CapId, FnId, UnitId } from "../../../microts/compiler/support/ids.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";

export interface Sample {
  readonly types: TypeInterner;
  readonly program: MirProgram;
}

export function start(): { types: TypeInterner; b: MirBuilder } {
  const types = new TypeInterner();
  return { types, b: new MirBuilder(types, "solid") };
}

export function emptyInit(b: MirBuilder): FnId {
  return b.addFn({ name: "init", role: "entry", ret: b.interner.unit }, () => {});
}

export function emptyDispose(b: MirBuilder, unit: UnitId): FnId {
  return b.addFn({ name: `${b.units.get(unit).name}.dispose`, role: "unit-dispose", params: [selfOf(b, unit)], ret: b.interner.unit }, () => {});
}

/** The parameter that receives the own reference of a unit. */
export function selfOf(b: MirBuilder, unit: UnitId) {
  return { name: "self", ty: b.interner.unitref(unit) };
}

/**
 * Stands for the allocation of an instance: no runtime operation does it, so the
 * function ends in a trap.
 */
export function allocation(b: MirBuilder, unit: UnitId): FnId {
  return b.addFn({ name: `${b.units.get(unit).name}.alloc`, role: "function", ret: b.interner.unitref(unit) }, (f) => f.trap("unreachable"));
}

export function uses(b: MirBuilder, fn: FnId, ...caps: readonly (readonly [cap: CapId, mode: CapMode])[]): void {
  b.fns.get(fn).caps = caps.map(([cap, mode]) => ({ cap, mode }));
}
