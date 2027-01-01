// Intrinsics: the library operations of the source language.
//
//   arguments, runtime operations     intrinsics-args.ts
//   what a callback does to an array  intrinsics-source.ts
//   loops                             intrinsics-loop.ts
//   the groups                        intrinsics-{numbers,text,sequences,search,transform,sort,values}.ts
//
// The table has one entry per intrinsic, so a new intrinsic is a type error here until it
// has a lowering. An entry evaluates its arguments in order and gives the result. The types
// come from the nodes: `typeArgs` is empty after monomorphisation.

import { type IntrinsicId, INTRINSICS } from "../hir/intrinsics.ts";
import type { HirIntrinsicExpr } from "../hir/nodes.ts";
import type { Operand } from "../mir/nodes.ts";
import { operandValue, type PlaceRef } from "./binding.ts";
import type { FnCx } from "./context.ts";
import { NUMBERS } from "./intrinsics-numbers.ts";
import { SEARCHES, searchPlace } from "./intrinsics-search.ts";
import { SEQUENCES } from "./intrinsics-sequences.ts";
import { SORTS } from "./intrinsics-sort.ts";
import { TEXT } from "./intrinsics-text.ts";
import { TRANSFORMATIONS } from "./intrinsics-transform.ts";
import { HOST, VALUES } from "./intrinsics-values.ts";
import { refOf } from "./targets.ts";

/** Lowers one intrinsic expression. An intrinsic of type `void` gives the unit constant. */
export type IntrinsicLowering = (cx: FnCx, expr: HirIntrinsicExpr) => Operand;

/** The value of an intrinsic expression. */
export function lowerIntrinsic(cx: FnCx, expr: HirIntrinsicExpr): Operand {
  return LOWERINGS[expr.op](cx, expr);
}

/**
 * The location the result of an intrinsic names, for one whose `resultAliases` is "self" or
 * "element" (`xs.at(-1)`, `xs.find(p)`): an optional location with the index in a local.
 * The temporary that holds the result of any other intrinsic.
 */
export function lowerIntrinsicPlace(cx: FnCx, expr: HirIntrinsicExpr): PlaceRef {
  const sharesObject = INTRINSICS[expr.op].resultAliases.some(({ via }) => via !== "elements");
  return sharesObject ? searchPlace(cx, expr) : refOf(cx, operandValue(lowerIntrinsic(cx, expr)));
}

export const LOWERINGS: Readonly<Record<IntrinsicId, IntrinsicLowering>> = {
  ...NUMBERS,
  ...TEXT,
  ...SEQUENCES,
  ...SEARCHES,
  ...TRANSFORMATIONS,
  ...SORTS,
  ...VALUES,
  ...HOST,
};
