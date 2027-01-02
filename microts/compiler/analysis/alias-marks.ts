// What the graph of `alias-ops.ts` records about tests and narrowed uses. The operations on
// objects do not say under which conditions they run; a mark says what the source has tested
// at a point, which type it relies on, and where a name gets a value the checker follows.
// The marks have no effect on objects: only `alias-narrow-flow.ts` reads them.

import type { HirExpr, HirNarrowExpr } from "../hir/nodes.ts";
import type { DefId, LocalId } from "../support/ids.ts";

export type Mark =
  /** The condition was evaluated, and it was true (`holds`) or false. */
  | { readonly kind: "test"; readonly cond: HirExpr; readonly holds: boolean }
  /** The operand of a `switch` is one of the labels, or none of them. */
  | { readonly kind: "case"; readonly scrutinee: HirExpr; readonly labels: readonly HirExpr[]; readonly holds: boolean }
  /** An operator has found the value to be present, or absent. */
  | { readonly kind: "presence"; readonly expr: HirExpr; readonly isPresent: boolean }
  /** The value is used at a type with fewer values. */
  | { readonly kind: "narrow"; readonly expr: HirNarrowExpr }
  /** An assignment has stored a value. `value` is null for the result of an arithmetic operator. */
  | { readonly kind: "assign"; readonly place: HirExpr; readonly value: HirExpr | null }
  /** A variable begins with the value, or with one of its declared type. `isPayload`: with the payload of the value, which is present. */
  | { readonly kind: "declare"; readonly local: LocalId; readonly value: HirExpr | null; readonly isPayload: boolean }
  /** The body of an inline lambda starts, with new values of its parameters. */
  | { readonly kind: "enter"; readonly def: DefId }
  /** A function value of the lambda exists from here on, with the variables it captures. */
  | { readonly kind: "closure"; readonly def: DefId }
  /** An operation of a dialect ran, which can run any code. */
  | { readonly kind: "unknown" };
