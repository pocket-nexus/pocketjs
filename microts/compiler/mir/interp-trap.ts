// A trap: the defined way in which a MIR program stops. It is an observation of the
// program, unlike a CompilerBug, which reports a state no verified program reaches.

import type { Span } from "../support/span.ts";
import type { TrapReason } from "./nodes.ts";

export type InterpTrapReason =
  | TrapReason
  /** A function of the runtime crate panics on its operands: a full capacity buffer, a radix outside 2..=36, a result without bound. */
  | "runtime"
  /** The run used up its step budget. */
  | "step-limit";

export class MirTrap extends Error {
  override readonly name = "MirTrap";
  /** The function that was running; null before the interpreter knows it. */
  fn: string | null = null;
  span: Span | null = null;

  constructor(
    readonly reason: InterpTrapReason,
    message: string,
  ) {
    super(message);
  }
}

export function trap(reason: InterpTrapReason, message: string): never {
  throw new MirTrap(reason, message);
}
