/**
 * What a source variable, and the place expression of a source program, is in the function
 * under construction.
 *
 * A source variable holds an object; the lowered one holds a value or names a place. The
 * alias facts decide which, and the result is one of the forms below. None of them copies:
 * a use that needs the value reads the place.
 */

import type { Operand, Place, Projection } from "../mir/nodes.ts";
import type { DefId, EnumId, LocalId, NoteId, TyId } from "../support/ids.ts";

/** One step below a place: a projection of MIR, or one that a test at run time selects. */
export type TargetStep =
  | { readonly kind: "proj"; readonly proj: Projection }
  /** `key` is a constant or an unprojected local of the enum type `def`, whose variants name properties. */
  | { readonly kind: "key"; readonly key: Operand; readonly def: EnumId }
  /** A property that several members of a union declare at one type. `members` are their variants. */
  | { readonly kind: "member"; readonly name: string; readonly members: readonly string[] }
  /** Selects nothing: the object after the steps before this one is that of a note (notes.ts). */
  | { readonly kind: "noted"; readonly note: NoteId };

/**
 * One storage location. `steps` is empty for a place of MIR. MIR has no projection for a
 * property selected at run time, so the steps from the first such selection on are kept
 * here, and a use of the target is a `match` over the key or the union (`withTarget`).
 */
export interface Target {
  readonly kind: "target";
  readonly base: Place;
  readonly steps: readonly TargetStep[];
  /** The type of the location after every step. */
  readonly ty: TyId;
}

/**
 * A location that exists only when `present` is true: an optional alias, and a parameter of
 * option type the callee writes through.
 */
export interface OptionalTarget {
  readonly kind: "optional";
  /** The option the source sees. It holds the payload, and its absence is the one `present` tells. */
  readonly ty: TyId;
  /** A constant, or a whole local of type bool. `p ??= v` on a stored location sets that local. */
  readonly present: Operand;
  /** Read only where `present` is true. */
  readonly payload: Target;
  /**
   * The payload has storage also when it is absent: the location is a parameter that was
   * passed as a flag and a place. It is false for an alias, whose indices select nothing then.
   */
  readonly stored: boolean;
}

/** What a place expression denotes. */
export type PlaceRef = Target | OptionalTarget;

/** A value that is not a place, such as a constant an inline lambda receives. */
export interface OperandValue {
  readonly kind: "operand";
  readonly operand: Operand;
}

/** An argument of a call: a value or a location; the mode of the parameter says what of it is passed. */
export type Arg = PlaceRef | OperandValue;

/**
 * A function value without a run-time form, together with the variables its code uses. The
 * variables are bindings of the function under construction, so a BoundFn is meaningful in
 * that function only.
 */
export type BoundFn =
  | { readonly kind: "function"; readonly def: DefId }
  | { readonly kind: "lambda"; readonly def: DefId; readonly captures: readonly BoundCapture[] };

export interface BoundCapture {
  readonly local: LocalId;
  /** The same object wherever the same variable is captured: instances merge captures by it. */
  readonly binding: VarBinding;
}

/** What a source variable is. */
export type VarBinding =
  | Arg
  /** A non-escaping parameter of an instance that is specialised for a function. */
  | { readonly kind: "static"; readonly fn: BoundFn };

export function operandValue(operand: Operand): OperandValue {
  return { kind: "operand", operand };
}

export function target(base: Place): Target {
  return { kind: "target", base, steps: [], ty: base.ty };
}

/** The place of a target without a run-time selection; null for one with a selection. */
export function plainPlace({ base, steps }: Target): Place | null {
  return steps.length === 0 ? base : null;
}

/** How one source parameter is passed to an instance. */
export type ParamAbi =
  /** Bound to a function: no MIR parameter. */
  | { readonly kind: "static" }
  | { readonly kind: "value"; readonly ty: TyId }
  /** A place the callee writes through. */
  | { readonly kind: "mut"; readonly ty: TyId }
  /**
   * Two MIR parameters: the presence flag and the payload, a place for the mode "mut".
   * `flag` is "mut" for a captured variable that the lambda can fill. `ty` is the option.
   */
  | { readonly kind: "optional"; readonly mode: "value" | "mut"; readonly flag: "value" | "mut"; readonly ty: TyId; readonly payload: TyId };
