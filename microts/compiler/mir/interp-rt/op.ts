// The form of an implementation of a runtime operation.

import { bug } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { InterpHost } from "../interp-machine.ts";
import type { ValueTypes } from "../interp-types.ts";
import type { Value } from "../interp-value.ts";

/** What an implementation knows about the use of its operation. */
export interface RtUse {
  readonly types: ValueTypes;
  readonly host: InterpHost;
  /** The types of the operands, the changed one included. */
  readonly args: readonly TyId[];
  /** The type of the result. */
  readonly ty: TyId;
}

export type RtImpl =
  /** A function of the operands and the host. */
  | { readonly kind: "pure"; readonly run: (args: readonly Value[], use: RtUse) => Value }
  /**
   * An operation that changes the place its first operand names. It receives the value of
   * that place and the other operands, and returns what the place holds afterwards. The
   * operands are read before the place is written, so a source that overlaps the target
   * shows its old content.
   */
  | { readonly kind: "update"; readonly run: (target: Value, args: readonly Value[], use: RtUse) => Update }
  /** The operation works on state that the named wave adds to the interpreter. */
  | { readonly kind: "later"; readonly wave: string };

export interface Update {
  readonly value: Value;
  readonly result: Value;
}

export const pure = (run: (args: readonly Value[], use: RtUse) => Value): RtImpl => ({ kind: "pure", run });
export const update = (run: (target: Value, args: readonly Value[], use: RtUse) => Update): RtImpl => ({ kind: "update", run });
export const later = (wave: string): RtImpl => ({ kind: "later", wave });

/** Operand `index`, which the verifier has shown to exist. */
export function arg(args: readonly Value[], index: number): Value {
  return args[index] ?? bug(`a runtime operation lacks the operand ${index}`);
}

/** The type of operand `index` of the operation, counted from the changed one. */
export function argType(use: RtUse, index: number): TyId {
  return use.args[index] ?? bug(`a runtime operation lacks the operand ${index}`);
}
