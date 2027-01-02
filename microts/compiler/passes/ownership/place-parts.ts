// Parts of places, as the borrow rules and the moves of Rust see them.

import { unreachable } from "../../support/assert.ts";
import { containsPlace, forgetIndices, stepsAlike } from "../../mir/dataflow-places.ts";
import type { Place } from "../../mir/nodes.ts";
import { placeType } from "../../mir/place.ts";
import { type Body, isDowncast, type OwnershipContext } from "./context.ts";

/** The place is inside the other one, and not the whole of it. */
export function isPartOf(part: Place, whole: Place): boolean {
  return whole.proj.length < part.proj.length && containsPlace(whole, part);
}

/** The number of steps from the start that are the same in both places, which have one base. */
export function sharedSteps(a: Place, b: Place): number {
  const end = a.proj.findIndex((step, i) => {
    const other = b.proj[i];
    return other === undefined || !stepsAlike(step, other);
  });
  return end < 0 ? a.proj.length : end;
}

/**
 * The places are in the payloads of two variants, in one value or in values of which nothing
 * says whether they are one. In one value they are in no execution: a statement that names
 * both stops the program.
 */
export function areVariants(a: Place, b: Place): boolean {
  const end = a.proj.findIndex((step, i) => {
    const other = b.proj[i];
    return other === undefined || (!stepsAlike(step, other) && step.kind !== "index");
  });
  const [step, other] = [a.proj[end], b.proj[end]];
  return step !== undefined && other !== undefined && isDowncast(step) && isDowncast(other);
}

/** The value the first downcast of the place is applied to. The type stays that of the place: only the storage counts. */
export function downcastOf(place: Place): Place | null {
  const at = place.proj.findIndex(isDowncast);
  return at < 0 ? null : { ...place, proj: place.proj.slice(0, at) };
}

/**
 * What a reference to a place borrows in Rust. An element of a `Vec`, of a capacity
 * buffer or of a pool is behind a method of the whole, and so is the payload of an enum
 * behind a pattern. The elements of a fixed array are not told apart, their fields are.
 */
export function borrowedPart(cx: OwnershipContext, { fn }: Pick<Body, "fn">, place: Place): Place {
  const env = cx.env(fn);
  const { base, proj } = place;
  const end = proj.findIndex((step, i) => {
    switch (step.kind) {
      case "index":
        return cx.types.get(placeType(env, base, proj.slice(0, i))).kind !== "fixed";
      case "unit":
        return step.instance.kind !== "const";
      case "some":
      case "variant":
      case "variantField":
        return true;
      case "field":
      case "tupleField":
      case "inner":
      case "cell":
        return false;
      default:
        return unreachable(step, "projection");
    }
  });
  return forgetIndices(end < 0 ? place : { ...place, proj: proj.slice(0, end) }, (operand) => operand.kind !== "const" || operand.value.kind !== "singleton");
}
