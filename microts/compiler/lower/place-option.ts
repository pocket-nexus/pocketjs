// Options as locations: a test for a present value, and the two cases of one.

import { proj } from "../mir/construct.ts";
import type { Operand } from "../mir/nodes.ts";
import type { PlaceRef, Target } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { knownPresence, optionalOf, projectTarget } from "./targets.ts";

/**
 * Runs one of two cases on a location of option type. `some` gets the location of the
 * payload. Each case is written once. Null for a case that does nothing.
 */
export function ifPresent(cx: FnCx, ref: PlaceRef, some: ((payload: Target) => void) | null, none: (() => void) | null): void {
  const { f } = cx;
  if (ref.kind === "target" && ref.steps.length === 0) {
    return f.match(
      ref.base,
      [
        { pattern: { kind: "some" }, body: () => some?.(projectTarget(cx, ref, proj.some)) },
        { pattern: { kind: "none" }, body: () => none?.() },
      ],
      { exhaustive: true },
    );
  }
  const at = optionalOf(cx, ref);
  const known = knownPresence(at);
  if (known !== null) return known ? some?.(at.payload) : none?.();
  if (some === null) return f.if_(not(cx, at.present), () => none?.());
  f.if_(at.present, () => some(at.payload), none ?? undefined);
}

/** Whether a location of option type holds a value, as a `bool`. */
export function isPresent(cx: FnCx, ref: PlaceRef): Operand {
  return optionalOf(cx, ref).present;
}

/** The negation of a `bool`. */
export function not(cx: FnCx, value: Operand): Operand {
  if (value.kind === "const" && value.value.kind === "bool") return cx.f.bool(!value.value.value);
  return cx.temp(cx.shared.types.bool, { kind: "unary", op: "not", value });
}
