// What may appear in which phase.

import { unreachable } from "../support/assert.ts";
import type { MirBlock, MirEntry, MirFn, MirStmt, Operand, PlaceBase, Projection, Rvalue } from "./nodes.ts";
import { type MirPhase, phaseAtLeast } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";
import { forEachOperand, forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

export function checkTablePhase(cx: VerifyContext): void {
  const { program } = cx;
  const { phase, tasks } = program;
  const lowered = phaseAtLeast(phase, "tasks-lowered");
  for (const { name, state, cell, resume } of tasks) {
    const unfit = [state, cell, resume].some((part) => (part !== null) !== lowered);
    if (unfit) cx.report("phase-task", `the task "${name}" ${lowered ? "lacks a part of its" : "has a part of a"} lowered form in the phase ${phase}`);
  }
  const slots: readonly { readonly slot: keyof MirEntry; readonly from: MirPhase; readonly needed: boolean }[] = [
    { slot: "resumeTask", from: "tasks-lowered", needed: tasks.length > 0 },
    { slot: "runHandler", from: "view-lowered", needed: program.handlers.length > 0 },
    { slot: "runReaction", from: "reactive-lowered", needed: program.reactions.length > 0 },
  ];
  for (const { slot, from, needed } of slots) {
    if (needed && phaseAtLeast(phase, from) && program.entry[slot] === null) cx.report("phase-entry", `the entry ${slot} is not set in the phase ${phase}`);
  }
}

export function checkFnPhase(cx: VerifyContext, fn: MirFn): void {
  const { phase } = cx.program;
  if (fn.async && phaseAtLeast(phase, "tasks-lowered")) cx.report("phase-async", `an async function in the phase ${phase}`, fn);
  if (fn.body !== null) checkBody(cx, fn, fn.body);
}

function checkBody(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const { phase } = cx.program;
  forEachStmt(body, (stmt: MirStmt) => {
    forEachOperand(stmt, (operand) => {
      if (!operandAllowed(operand, phase)) cx.report("phase-operand", `an operand "${operand.kind}" in the phase ${phase}`, fn, stmt);
    });
    forEachPlace(stmt, fn, ({ base, proj }) => {
      if (!baseAllowed(base, phase)) cx.report("phase-place", `a place with the base "${base.kind}" in the phase ${phase}`, fn, stmt);
      const downcast = phase === "owned" ? proj.find(isDowncast) : undefined;
      if (downcast !== undefined) cx.report("phase-downcast", `a place with the projection "${downcast.kind}" in the phase ${phase}`, fn, stmt);
    });
    if (phase !== "owned") {
      if (stmt.kind === "unwrap") cx.report("phase-unwrap", `an unwrap in the phase ${phase}`, fn, stmt);
      if (stmt.kind === "match" && stmt.arms.some((arm) => arm.binds.length > 0)) cx.report("phase-bind", `an arm of a match binds locals in the phase ${phase}`, fn, stmt);
    }
    const value = rvalueOf(stmt);
    if (value === null) return;
    if (!rvalueAllowed(value, phase)) cx.report("phase-rvalue", `"${value.kind}" in the phase ${phase}`, fn, stmt);
    if (value.kind === "await" && !fn.async && phase === "built") cx.report("await-context", "an await in a function that is not async", fn, stmt);
    if (value.kind === "rt") {
      const { from, until } = cx.rtInfo(value.op);
      const inRange = phaseAtLeast(phase, from) && phaseAtLeast(until, phase);
      if (!inRange) cx.report("phase-rt", `"${value.op}" exists from ${from} to ${until}, not in the phase ${phase}`, fn, stmt);
    }
  });
}

function operandAllowed(operand: Operand, phase: MirPhase): boolean {
  switch (operand.kind) {
    case "const":
      return true;
    case "read":
      return phase !== "owned";
    case "copy":
    case "move":
    case "borrow":
    case "borrowMut":
      return phase === "owned";
    default:
      return unreachable(operand, "operand");
  }
}

function baseAllowed(base: PlaceBase, phase: MirPhase): boolean {
  switch (base.kind) {
    case "local":
    case "static":
      return true;
    case "cell":
      return !phaseAtLeast(phase, "reactive-lowered");
    case "cap":
      return phaseAtLeast(phase, "reactive-lowered");
    default:
      return unreachable(base, "place base");
  }
}

/** A projection that is valid for one case of the value before it. */
function isDowncast(step: Projection): boolean {
  switch (step.kind) {
    case "variant":
    case "variantField":
    case "some":
      return true;
    case "field":
    case "tupleField":
    case "index":
    case "inner":
    case "unit":
    case "cell":
      return false;
    default:
      return unreachable(step, "projection");
  }
}

function rvalueAllowed(value: Rvalue, phase: MirPhase): boolean {
  switch (value.kind) {
    case "await":
      return !phaseAtLeast(phase, "tasks-lowered");
    case "clone":
      return phase === "owned";
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "call":
    case "rt":
    case "ref":
    case "take":
    case "replace":
      return true;
    default:
      return unreachable(value, "rvalue");
  }
}
