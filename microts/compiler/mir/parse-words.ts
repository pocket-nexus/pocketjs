// The closed sets of words in the text form. Each is a Record over the union it spells,
// so a new member of the union is a type error here.

import type { Dialect } from "../hir/nodes.ts";
import type { NewtypeUnit } from "../types/defs.ts";
import type { ShapeDeclKind } from "../types/keys.ts";
import type {
  CapMode,
  CellAccessMode,
  ChildVia,
  CloneReason,
  HandlerDef,
  MirBinaryOp,
  MirFnRole,
  MirPhase,
  MirUnaryOp,
  ReactionRole,
  SolidReactionInfo,
  SumOrigin,
  TrapReason,
  UnitKind,
  VueReactionInfo,
} from "./nodes.ts";

type Words<K extends string> = Readonly<Record<K, true>>;

export const PHASES: Words<MirPhase> = {
  built: true, "tasks-lowered": true, "view-lowered": true, "reactive-lowered": true, "repr-selected": true, owned: true,
};
export const DIALECTS: Words<Dialect> = { solid: true, vue: true };
export const NEWTYPE_UNITS: Words<NewtypeUnit> = { px: true, deg: true, ms: true, color: true, style: true };
export const SUM_ORIGINS: Words<SumOrigin> = {
  "closure-set": true, "cell-set": true, "task-state": true, "input-event": true,
};
export const CAP_MODES: Words<CapMode> = { shared: true, exclusive: true };
/** The word before `struct` for a shape that its declaration identifies. */
export const NOMINAL_WORDS: Readonly<Record<ShapeDeclKind, string>> = { type: "recursive", class: "class", "anonymous-class": "anonymous" };
export const SHAPE_DECL_KINDS = ["type", "class", "anonymous-class"] as const satisfies readonly ShapeDeclKind[];
export const UNIT_KINDS: Words<UnitKind> = { module: true, component: true, branch: true, row: true, slot: true };
export const CHILD_VIAS: Words<ChildVia> = { child: true, branch: true, row: true, slot: true };
export const REACTION_ROLES: Words<ReactionRole> = { memo: true, render: true, effect: true, region: true };
export const FIRST_RUNS: Words<SolidReactionInfo["firstRun"]> = { immediate: true, "after-setup": true };
export const FLUSHES: Words<VueReactionInfo["flush"]> = { pre: true, post: true, sync: true };
export const HANDLER_SOURCES: Words<HandlerDef["source"]> = { action: true, axis: true, motion: true, press: true };
export const FN_ROLES: Words<MirFnRole> = {
  function: true, closure: true, dispatch: true, "module-init": true, "unit-setup": true, "unit-dispose": true,
  reaction: true, refresh: true, handler: true, "task-start": true, "task-resume": true, entry: true, extern: true,
};
export const CELL_ACCESS: Words<CellAccessMode> = { tracked: true, untracked: true, raw: true };
export const UNARY_OPS: Words<MirUnaryOp> = { not: true, neg: true, bitNot: true };
export const BINARY_OPS: Words<MirBinaryOp> = {
  add: true, sub: true, mul: true, div: true, rem: true, bitAnd: true, bitOr: true, bitXor: true, shl: true, shr: true, ushr: true,
  eq: true, ne: true, lt: true, le: true, gt: true, ge: true,
};
export const CLONE_REASONS: Words<CloneReason> = {
  "live-after-consume": true, "borrowed-source": true, "call-overlap": true,
  "loop-carried": true, "collect-from-borrow": true, "cell-snapshot": true, "row-item": true,
};
export const TRAP_REASONS: Words<TrapReason> = {
  unreachable: true, "assert-present": true, "assert-variant": true, "narrowing-mismatch": true, "index-out-of-range": true, "recursion-limit": true, throw: true,
};
