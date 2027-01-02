// Internal invariant failures. Problems in the user's program are reported through
// Diagnostics; a CompilerBug means the compiler itself broke one of its invariants.

export interface CompilerBugInfo {
  /** Name of the pass that was running. */
  readonly pass?: string;
  /** Printed form of the offending node. */
  readonly detail?: string;
}

export class CompilerBug extends Error {
  override readonly name = "CompilerBug";
  /** Writable: the driver fills it in when the throw site does not know its pass. */
  pass?: string;
  readonly detail?: string;

  constructor(message: string, info: CompilerBugInfo = {}) {
    super(message);
    if (info.pass !== undefined) this.pass = info.pass;
    if (info.detail !== undefined) this.detail = info.detail;
  }
}

export function bug(message: string, info?: CompilerBugInfo): never {
  throw new CompilerBug(message, info);
}

export function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new CompilerBug(message);
}

/**
 * Closes a switch over a discriminated union: an unhandled member is a type error at
 * the call, and a value that escaped the type system throws at run time.
 */
export function unreachable(x: never, what = "value"): never {
  throw new CompilerBug(`unexpected ${what}: ${describe(x)}`);
}

function describe(x: unknown): string {
  if (typeof x === "object" && x !== null && "kind" in x) return `kind "${String(x.kind)}"`;
  // String(x) throws on an object without a prototype, which would hide the bug.
  if (typeof x === "object" && x !== null) return `object with keys [${Object.keys(x).join(", ")}]`;
  return String(x);
}
