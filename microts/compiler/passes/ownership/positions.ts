// Elements at positions the program computes: nothing in two such places says whether they
// are one element.

import { op, rv } from "../../mir/construct.ts";
import { stepsAlike } from "../../mir/dataflow-places.ts";
import type { MirFn, MirStmt, Operand, Place } from "../../mir/nodes.ts";
import { operandType } from "../../mir/place.ts";
import type { Span } from "../../support/span.ts";
import { localPlace, type OwnershipContext } from "./context.ts";
import { letValue } from "./edit.ts";

/** Two index operands at the same depth of two places. */
export type PositionPair = readonly [Operand, Operand];

/** The pairs of positions that differ in the text: the places share storage only where each pair is one position. Empty: the positions do not matter. */
export function positionPairs(a: Place, b: Place): readonly PositionPair[] {
  return a.proj.flatMap((step, i): PositionPair[] => {
    const other = b.proj[i];
    return step.kind === "index" && other?.kind === "index" && !stepsAlike(step, other) ? [[step.index, other.index]] : [];
  });
}

/** Stops the program when each pair is one position. */
export function trapWhereSame(cx: OwnershipContext, fn: MirFn, pairs: readonly PositionPair[], span: Span): readonly MirStmt[] {
  const { bool, usize } = cx.types;
  const [first, ...others] = pairs;
  if (first === undefined) return [{ kind: "trap", reason: "unreachable", message: null, span }];
  const found: MirStmt[] = [];
  const position = (operand: Operand): Operand => {
    const held = letValue(fn, "position", usize, rv.cast(operand, usize), span);
    found.push(held);
    return op.read(localPlace(fn, held.local));
  };
  const [a, b] = operandType(first[0]) === operandType(first[1]) ? first : first.map(position);
  const same = letValue(fn, "same", bool, rv.binary("eq", a ?? first[0], b ?? first[1]), span);
  return [...found, same, { kind: "if", cond: op.read(localPlace(fn, same.local)), then: { stmts: [...trapWhereSame(cx, fn, others, span)] }, else: null, span }];
}

/** Every pair of `known` is among the pairs: where not all of `known` are one position, not all of these are. */
export function includesPairs(pairs: readonly PositionPair[], known: readonly PositionPair[]): boolean {
  const alike = (a: Operand, b: Operand) => stepsAlike({ kind: "index", index: a }, { kind: "index", index: b });
  return known.every(([a, b]) => pairs.some(([x, y]) => (alike(a, x) && alike(b, y)) || (alike(a, y) && alike(b, x))));
}
