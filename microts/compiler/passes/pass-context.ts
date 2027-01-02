import type { TypeInterner } from "../types/interner.ts";

/** What a pass works with besides the program. A pass is `(program, context) → void` and rewrites in place. */
export interface PassContext {
  /** The interner of the program's types. */
  readonly types: TypeInterner;
}
