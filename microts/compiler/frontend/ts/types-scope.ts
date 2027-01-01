// What the expression frontend gives the type lowering: the type parameters in scope, and
// the types of fields that only their initialisers know.
import type ts from "typescript";
import type { DefId, TyId } from "../../support/ids.ts";
import type { Entry } from "./types-report.ts";

/**
 * The type parameters of one generic function, inside those of the functions around it.
 * Made by `openScope`, entered by `within` as often as needed: it keeps what was lowered.
 */
export interface TypeScope {
  readonly params: ReadonlyMap<ts.Symbol, DefId>;
  readonly outer: TypeScope | null;
  /** Types that depend on the parameters of this scope. In the outermost scope, all others. */
  readonly entries: Map<ts.Type, Entry>;
}

/**
 * The type of a class field without an annotation, which is that of its initialiser as the
 * expression frontend lowers it. Asked when the checker's type does not say which number
 * type the field has, or is the type of one literal. The answer contains no type parameter.
 * The implementation may use the type lowering while it runs.
 */
export type FieldInference = (declaration: ts.PropertyDeclaration) => TyId;
