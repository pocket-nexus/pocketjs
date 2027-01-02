import type { AliasFacts } from "../analysis/alias-facts.ts";
import type { ClosureFacts } from "../analysis/closure-facts.ts";
import type { HirProgram } from "../hir/nodes.ts";
import type { MirBuilder } from "../mir/builder.ts";
import type { DefId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { ClosureValues } from "./closures.ts";
import type { Instances } from "./instances.ts";
import type { ModuleState } from "./module.ts";
import type { Notes } from "./notes.ts";
import type { FunctionWrites } from "./place-writes.ts";
import type { TypeLowering } from "./types.ts";

/** The program-wide tables of one lowering. Every function under construction refers to them. */
export interface Shared {
  /** Monomorphic. */
  readonly program: HirProgram;
  readonly types: TypeInterner;
  readonly closures: ClosureFacts;
  readonly alias: AliasFacts;
  /** The program under construction. */
  readonly b: MirBuilder;
  readonly tys: TypeLowering;
  readonly state: ModuleState;
  readonly instances: Instances;
  readonly closureValues: ClosureValues;
  /** Null for a program that is lowered without notes. */
  readonly notes: Notes | null;
  /** Filled by `place-writes.ts` for the functions it has gone through. */
  readonly functionWrites: Map<DefId, FunctionWrites>;
  /** A readable name of a definition with its type arguments and the functions around it. It identifies nothing. */
  nameOf(def: DefId): string;
  /** The definition of the program as written that a definition is an instance of. */
  sourceOf(def: DefId): DefId;
}
