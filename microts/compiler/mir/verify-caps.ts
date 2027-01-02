// The capabilities a function needs for what its own body does: for the places it
// reaches, for the runtime operations it uses, and for the functions it calls, whose
// needs are the lists in `MirFn.caps`. The effect analysis computes the lists as the
// least fixpoint of `requiredCaps` over the call graph.
//
// Before the reactive lowering, tracking, refreshing a memo and notification are implicit
// in an access to a cell. That work is not counted here: a cell access needs the
// capability of the cell's unit, shared for a read and exclusive for a write, whatever
// its access mode.

import { bug, unreachable } from "../support/assert.ts";
import type { CapId, FnId } from "../support/ids.ts";
import type { CapDef, CapMode, CapUse, MirFn, MirProgram, MirStmt, Place, RtStatic } from "./nodes.ts";
import { type RtCap, type RtOp, rtOpInfo, type RtOpInfo } from "./rtops.ts";
import { implicitWrites } from "./verify-args.ts";
import { calleesOf } from "./verify-refs.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachPlace, forEachStmt, type PlaceAccess, rvalueOf } from "./walk.ts";

interface Need {
  /** Null when the program has no capability for the use. */
  readonly cap: CapId | null;
  readonly mode: CapMode;
  /** What needs it, for messages. */
  readonly use: string;
  readonly stmt: MirStmt | null;
}

/**
 * The direct requirement of one function, in the order of the capability table. An
 * extern function needs its module's capability exclusively: the application implements
 * it as a method on `&mut self`.
 */
export function requiredCaps(program: MirProgram, fn: MirFn): CapUse[] {
  const modes = new Map<CapId, CapMode>();
  for (const { cap, mode, use } of needsOf(program, fn, rtOpInfo)) {
    if (cap === null) return bug(`"${fn.name}": ${use} needs a capability the program does not have`);
    if (modes.get(cap) !== "exclusive") modes.set(cap, mode);
  }
  return [...modes].map(([cap, mode]) => ({ cap, mode })).sort((a, b) => a.cap - b.cap);
}

/** Whether a function that holds `held` can use the capability in the mode `needed`. */
export function capModeCovers(held: CapMode, needed: CapMode): boolean {
  return held === "exclusive" || needed === "shared";
}

export function checkCapabilities(cx: VerifyContext, fn: MirFn): void {
  const held = new Map<CapId, CapMode>();
  for (const { cap, mode } of fn.caps) {
    if (held.has(cap)) cx.report("capability", `the capability "${nameOf(cx.program, cap)}" is listed twice`, fn);
    held.set(cap, mode);
  }
  // An extern function of no module has no capability to need: the rule "extern-fn" reports it.
  if (fn.role === "extern" && externCap(cx.program, fn.id) === null) return;
  const reported = new Set<CapId | null>();
  for (const { cap, mode, use, stmt } of needsOf(cx.program, fn, cx.rtInfo)) {
    const mine = cap === null ? undefined : held.get(cap);
    if ((mine !== undefined && capModeCovers(mine, mode)) || reported.has(cap)) continue;
    reported.add(cap);
    const what = cap === null ? "a capability the program does not have" : `the capability "${nameOf(cx.program, cap)}" in the mode ${mode}`;
    cx.report("capability", `${use} needs ${what}`, fn, stmt);
  }
}

function nameOf({ caps }: MirProgram, cap: CapId): string {
  return caps.get(cap).name;
}

function needsOf(program: MirProgram, fn: MirFn, rtInfo: (op: RtOp) => RtOpInfo): readonly Need[] {
  if (fn.role === "extern") return [{ cap: externCap(program, fn.id), mode: "exclusive", use: "an extern function", stmt: null }];
  const needs: Need[] = [];
  if (fn.body === null) return needs;
  forEachStmt(fn.body, (stmt) => {
    const need = (cap: CapId | null, mode: CapMode, use: string) => void needs.push({ cap, mode, use, stmt });
    forEachPlace(stmt, fn, (place, access) => {
      const cap = capOfPlace(program, place);
      if (cap !== null) need(cap, modeOf(access), "a place");
    });
    for (const { place, by } of implicitWrites(program, fn, stmt, rtInfo)) {
      const cap = capOfPlace(program, place);
      if (cap !== null) need(cap, "exclusive", by);
    }
    const value = rvalueOf(stmt);
    if (value === null) return;
    for (const callee of calleesOf(value)) {
      const { name, caps } = program.fns.get(callee);
      for (const { cap, mode } of caps) need(cap, mode, `"${name}"`);
    }
    if (value.kind !== "rt") return;
    for (const { cap, mode } of rtInfo(value.op).caps) need(cap === "unit" ? unitCap(program, value.statics) : serviceCap(program, cap), mode, `"${value.op}"`);
  });
  return needs;
}

/** The storage a runtime operation works on: that of its first `unit` static, else that of the unit of its first `cell` static. */
function unitCap({ units, cells }: MirProgram, statics: readonly RtStatic[]): CapId | null {
  const unit = statics.find((arg) => arg.kind === "unit");
  if (unit !== undefined) return units.get(unit.unit).cap;
  const cell = statics.find((arg) => arg.kind === "cell");
  return cell === undefined ? null : units.get(cells.get(cell.cell).unit).cap;
}

function capOfPlace({ units, cells }: MirProgram, { base }: Place): CapId | null {
  if (base.kind === "cap") return base.cap;
  return base.kind === "cell" ? units.get(cells.get(base.cell).unit).cap : null;
}

function modeOf(access: PlaceAccess): CapMode {
  switch (access) {
    case "read":
    case "borrow":
    case "name":
    // A value local copies the part it binds: nothing is moved out of a capability.
    case "bind":
      return "shared";
    // A moved value leaves its place without one, which is a write.
    case "move":
    case "write":
    case "readWrite":
    case "borrowMut":
      return "exclusive";
    default:
      return unreachable(access, "place access");
  }
}

function serviceCap({ caps }: MirProgram, kind: Exclude<RtCap, "unit">): CapId | null {
  return firstCap(caps, (def) => def.kind.kind === kind);
}

function firstCap(caps: Iterable<CapDef>, holds: (def: CapDef) => boolean): CapId | null {
  for (const def of caps) if (holds(def)) return def.id;
  return null;
}

function externCap({ externs }: MirProgram, fn: FnId): CapId | null {
  return externs.find((extern) => extern.fns.includes(fn))?.cap ?? null;
}
