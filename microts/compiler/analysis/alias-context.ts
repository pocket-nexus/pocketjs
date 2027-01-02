// What the analysis of one function needs to know of the program and of the function.

import type { HirFnDef, HirProgram } from "../hir/nodes.ts";
import type { DefId, ExprId, LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Change } from "./alias-edits.ts";
import type { EventLog, Position } from "./alias-events.ts";
import type { LiveSet, Liveness } from "./alias-liveness.ts";
import type { ArgOp, Body, CallInfo } from "./alias-ops.ts";
import type { PathSpace } from "./alias-path-space.ts";
import type { Path } from "./alias-paths.ts";
import type { SharedNames } from "./alias-sharing.ts";
import type { Cause } from "./alias-pairs.ts";
import type { Effect, Summary } from "./alias-summary.ts";
import type { ClosureFacts } from "./closure-facts.ts";

/** The program, and the decisions of the rounds before. */
export interface Context {
  readonly program: HirProgram;
  readonly types: TypeInterner;
  readonly paths: PathSpace;
  readonly closures: ClosureFacts;
  /** Null for an extern function: it gets values and returns a new one. */
  summary(def: DefId): Summary | null;
  /** The local stands for the place of its initialiser. */
  isAlias(local: LocalId): boolean;
  /** The function returns a value although some `return` names a place. */
  isPinned(def: DefId): boolean;
  /** Code of the program calls the function, so its summary has a reader. */
  isCalled(def: DefId): boolean;
  /** The variable holds an integer or a member of an enum: it can be part of a position. */
  isPosition(local: LocalId): boolean;
  /** Two activations of the function can exist at the same time: calls lead from it back to it. */
  isRecursive(def: DefId): boolean;
  /** Some code assigns the variable after its initialisation. */
  isAssigned(local: LocalId): boolean;
}

export interface FnInfo {
  readonly def: HirFnDef;
  readonly body: Body;
  /** The operations that pass an argument, by the temporary that holds it. */
  readonly args: ReadonlyMap<LocalId, ArgOp>;
  /** The temporaries that name a place during a loop, or while other operands are evaluated. */
  readonly held: ReadonlySet<LocalId>;
  /** The definitions its calls can run. */
  readonly callees: readonly DefId[];
  readonly live: Liveness;
  /** The parameters and the captured variables that are not cells. */
  readonly outer: LiveSet;
  /** The parameters that are assigned other than by `??=`: they can name another object than the caller's. */
  readonly detached: LiveSet;
}

/** Another name of an object that is written. */
export interface Stale {
  /** The slot whose value in the output does not change. */
  readonly other: Path;
  readonly cause: Cause;
}

export interface WriteRecord {
  /** Just after the write. */
  readonly position: Position;
  readonly path: Path;
  readonly effect: Effect;
  /** For a write that moves elements: which ones. */
  readonly change: Change;
  readonly scalar: boolean;
  readonly span: Span;
  /** The binding aliases the write goes through. */
  readonly chain: readonly LocalId[];
  readonly stale: readonly Stale[];
  /** The binding aliases whose place is replaced, or is another one afterwards. */
  readonly ended: readonly LocalId[];
  readonly call: CallWrite | null;
}

/** A write that a callee does. */
export interface CallWrite {
  readonly info: CallInfo;
  readonly target: DefId;
  /** The write in the callee. */
  readonly inside: Span;
  /** Slots the callee uses during the call. */
  readonly temporaries: LiveSet;
  /** The callee writes another name and `path` is stale; otherwise it writes `path`. */
  readonly demand: Cause | null;
}

export type Issue =
  /** A "mut" argument is one of several objects. */
  | { readonly kind: "chosen"; readonly span: Span; readonly call: CallInfo; readonly places: readonly Stale[] }
  /** The callee writes below an argument, and another argument or captured variable names the same object. */
  | { readonly kind: "overlap"; readonly span: Span; readonly written: Path; readonly other: Path; readonly otherSpan: Span; readonly inside: Span }
  /** The array of a running comparator is used. */
  | { readonly kind: "sorting"; readonly span: Span; readonly array: Path; readonly sort: Span };

/** A read that makes a value of a place. An argument that the callee only looks at is none. */
export interface ValueRead {
  readonly exprs: readonly ExprId[];
  readonly path: Path;
  readonly chain: readonly LocalId[];
  /** Just after the read. */
  readonly position: Position;
  /** Where the log has the append that the store of the value is when its index is the length; null for every other read. */
  append: Position | null;
}

/** What the last pass over a function collects. */
export interface Sink {
  readonly log: EventLog;
  readonly writes: WriteRecord[];
  /** The binding aliases through which a slot gets the value it has: no object changes, and the code still writes. */
  readonly rewritten: Set<LocalId>;
  readonly issues: Issue[];
  readonly reads: ValueRead[];
  /** The arguments that cannot stand for the caller's place during the call, because of the write. */
  readonly overlapped: { readonly local: LocalId; readonly write: WriteRecord }[];
  /** What its calls say about the names of their callees. */
  readonly shared: SharedNames[];
  /** The locals that stand for the place of their initialiser. */
  readonly aliases: Set<LocalId>;
  /** The temporaries of arguments that stand for the caller's place. */
  readonly passed: Set<LocalId>;
}
