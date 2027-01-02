// Judges the recorded writes of a function: a write is legal when no slot that it leaves
// with an old value is read afterwards, and no binding alias whose place it changes is used.

import type { LocalId } from "../support/ids.ts";
import type { Span } from "../support/span.ts";
import type { FnInfo, Issue, Sink, Stale, WriteRecord } from "./alias-context.ts";
import type { Path, Root } from "./alias-paths.ts";
import { addDemand, type Demand } from "./alias-summary.ts";

/** Why a local, or the array of a loop, that could stand for a place holds a value: its place is replaced while it is in use. */
export interface Demotion {
  readonly local: LocalId;
  readonly write: WriteRecord;
}

export type Violation =
  /** An object is written and another name of it is read later. */
  | { readonly kind: "stale"; readonly write: WriteRecord; readonly stale: Stale }
  /** The place of an argument is replaced while the callee, or its result, uses it. */
  | { readonly kind: "held"; readonly write: WriteRecord; readonly place: Path; readonly since: Span }
  /** A parameter the function writes through is assigned. */
  | { readonly kind: "reassigned"; readonly param: LocalId; readonly write: WriteRecord }
  | { readonly kind: "issue"; readonly issue: Issue };

export interface Verdict {
  readonly demotions: readonly Demotion[];
  readonly demands: readonly Demand[];
  readonly violations: readonly Violation[];
}

/** `isEntered`: the host calls the function, and nothing checks what it does with its arguments afterwards. */
/** `isLent`: the argument is a value of the callee that stands for the caller's place. It can be a value of its own instead. */
export function judge(fn: FnInfo, { log, writes, issues, overlapped }: Sink, isEntered: boolean, isLent: (local: LocalId) => boolean): Verdict {
  const demotions: Demotion[] = [...overlapped];
  const demands: Demand[] = [];
  const violations: Violation[] = issues.map((issue) => ({ kind: "issue", issue }));
  const reassigned = new Set<LocalId>();
  for (const write of writes) {
    const { path, position } = write;
    for (const local of write.ended) {
      if (!log.alias(local, position)) continue;
      if (!isArgument(fn, local) || isLent(local)) demotions.push({ local, write });
      else violations.push({ kind: "held", write, ...heldPlace(fn, local, path) });
    }
    const { root, steps } = path;
    if (root.kind === "local" && fn.detached.has(root.local) && write.call?.demand == null && (steps.length > 0 || write.effect !== "slot")) {
      // The assignment of the parameter is the problem, whatever else the write does.
      if (!reassigned.has(root.local)) violations.push({ kind: "reassigned", param: root.local, write });
      reassigned.add(root.local);
      continue;
    }
    for (const stale of write.stale) {
      const future = log.slot(stale.other, position, "sharing");
      // A value that is one of several objects can be the caller's object or another one: no
      // caller can rely on the write, so it is rejected here.
      const isRejected = future === "read" || (future === "caller" && (stale.cause.origin === "chosen" || (isEntered && isArgumentRoot(stale.other.root))));
      if (isRejected) violations.push({ kind: "stale", write, stale });
      // The caller sees the slot where it is when the function returns. What was there at the entry has no other place.
      else if (future === "caller") for (const path of log.atReturn(stale.other, position)) addDemand(demands, { path, span: write.span, cause: stale.cause });
    }
  }
  return { demotions, demands, violations };
}

function isArgumentRoot(root: Root): boolean {
  return root.kind === "old" ? isArgumentRoot(root.of) : root.kind === "local";
}

/** An argument the callee writes, or returns a part of, has to stay the place it is. */
function isArgument(fn: FnInfo, local: LocalId): boolean {
  return fn.body.blocks.some(({ ops }) => ops.some((op) => op.kind === "arg" && op.local === local));
}

function heldPlace(fn: FnInfo, local: LocalId, path: Path): { readonly place: Path; readonly since: Span } {
  for (const { ops } of fn.body.blocks) for (const op of ops) if (op.kind === "arg" && op.local === local) return { place: path, since: op.span };
  return { place: path, since: fn.def.span };
}
