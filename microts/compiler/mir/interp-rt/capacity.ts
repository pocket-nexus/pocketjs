// The declared capacity of `Cap<string, N>` and `Cap<T[], N>`.

import { trap } from "../interp-trap.ts";
import { expectItems, type Value } from "../interp-value.ts";
import type { TyId } from "../../support/ids.ts";
import { argType, type RtUse } from "./op.ts";

/**
 * Tests the new value of the changed operand against its capacity, in elements or in
 * bytes of UTF-8. The rule is that of a development build, which stops; a release build
 * keeps the part that fits.
 */
export function assertCapacity(use: RtUse, value: Value): void {
  assertFits(use, argType(use, 0), value);
}

/** The same test for a value that gets the type `ty`. */
export function assertFits(use: RtUse, ty: TyId, value: Value): void {
  const capacity = use.types.capacityOf(ty);
  if (capacity === null) return;
  const size = typeof value === "string" ? Buffer.byteLength(value) : expectItems(value).length;
  if (size > capacity) trap("runtime", `capacity ${capacity} exceeded`);
}
