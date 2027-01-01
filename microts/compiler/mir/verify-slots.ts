// The functions the program tables name: each has the role and the signature its slot
// gives it, because generated code calls it through the slot.

import type { FnId, TyId } from "../support/ids.ts";
import type { CellDef, CellEquals, MirFnRole } from "./nodes.ts";
import { phaseAtLeast } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";

interface Slot {
  readonly role: MirFnRole;
  /** Null: another rule compares the type. */
  readonly ret: TyId | null;
  /** The types of the leading parameters. */
  readonly params: readonly TyId[];
  /** More parameters may follow. */
  readonly open?: boolean;
}

type Expect = (id: FnId | null, slot: string, signature: Slot) => void;

export function checkSlots(cx: VerifyContext): void {
  const { fns } = cx.program;
  const expect: Expect = (id, slot, { role, ret, params, open = false }) => {
    if (id === null) return;
    const fn = fns.get(id);
    const bad = (message: string) => cx.report("slot-fn", `${slot} is "${fn.name}", ${message}`);
    if (fn.role !== role) bad(`a function of the role ${fn.role} and not ${role}`);
    if (ret !== null && fn.ret !== ret) bad(`which returns ${cx.show(fn.ret)} and not ${cx.show(ret)}`);
    const given = fn.params.map((param) => fn.locals.get(param).ty);
    for (const [i, want] of params.entries()) {
      if (given[i] !== want) return bad(`which has no parameter ${i} of the type ${cx.show(want)}`);
    }
    if (!open && given.length > params.length) bad(`which takes ${given.length} parameters and not ${params.length}`);
  };
  checkEntry(cx, expect);
  checkOwned(cx, expect);
  checkTasks(cx, expect);
  checkEquality(cx);
}

function checkEntry(cx: VerifyContext, expect: Expect): void {
  const { types: t, program } = cx;
  const { init, unmount, runReaction, runHandler, resumeTask } = program.entry;
  const entry = (...params: readonly TyId[]): Slot => ({ role: "entry", ret: t.unit, params });
  expect(init, "the entry init", entry());
  expect(unmount, "the entry unmount", entry());
  expect(runReaction, "the entry runReaction", entry(t.u32, t.instance()));
  expect(resumeTask, "the entry resumeTask", entry(t.u32, t.instance()));
  if (runHandler === null) return;
  const event = [...program.types.sums].find((sum) => sum.origin === "input-event");
  if (event === undefined) cx.report("slot-fn", "the entry runHandler is set in a program without an input-event sum");
  else expect(runHandler, "the entry runHandler", entry(t.u32, t.instance(), t.sum(event.id)));
}

/** The functions of a unit. All but the setup take the reference of their own instance first. */
function checkOwned(cx: VerifyContext, expect: Expect): void {
  const { types: t, program } = cx;
  const { units, reactions, handlers, phase } = program;
  for (const [id, { name, lexical, setup, dispose }] of units.entries()) {
    const outer = lexical === null ? [] : [t.unitref(lexical)];
    expect(setup, `the setup of the unit "${name}"`, { role: "unit-setup", ret: t.unitref(id), params: outer, open: true });
    expect(dispose, `the dispose of the unit "${name}"`, { role: "unit-dispose", ret: t.unit, params: [t.unitref(id)] });
  }
  for (const { name, unit, role, body, refresh } of reactions) {
    const params = [t.unitref(unit)];
    // The rule "derived-cell" compares the type a memo body returns with the cell.
    expect(body, `the body of the reaction "${name}"`, { role: "reaction", ret: role === "memo" ? null : t.unit, params });
    if (refresh === null) continue;
    expect(refresh, `the refresh function of the reaction "${name}"`, { role: "refresh", ret: t.unit, params });
    if (role !== "memo") cx.report("refresh-fn", `the reaction "${name}" of the role ${role} has a refresh function`);
    if (!phaseAtLeast(phase, "reactive-lowered")) cx.report("refresh-fn", `the reaction "${name}" has a refresh function in the phase ${phase}`);
  }
  for (const { name, unit, fn } of handlers) {
    expect(fn, `the function of the handler "${name}"`, { role: "handler", ret: t.unit, params: [t.unitref(unit)], open: true });
  }
}

function checkTasks(cx: VerifyContext, expect: Expect): void {
  const { types: t, program } = cx;
  const lowered = phaseAtLeast(program.phase, "tasks-lowered");
  for (const { name, unit, fn, result, resume } of program.tasks) {
    const slot = `the function of the task "${name}"`;
    if (!lowered && !program.fns.get(fn).async) cx.report("slot-fn", `${slot} is not async`);
    expect(fn, slot, { role: "task-start", ret: lowered ? null : result, params: [], open: true });
    expect(resume, `the resume function of the task "${name}"`, { role: "task-resume", ret: t.unit, params: [t.unitref(unit)] });
  }
}

function checkEquality(cx: VerifyContext): void {
  for (const cell of cx.program.cells) {
    const equals = equalsOf(cell);
    if (equals?.kind !== "fn") continue;
    const fn = cx.program.fns.get(equals.fn);
    const fits = fn.ret === cx.types.bool && fn.params.length === 2 && fn.params.every((param) => fn.locals.get(param).ty === cell.ty);
    if (!fits) cx.report("slot-fn", `the equality function "${fn.name}" of the cell "${cell.name}" does not compare two of its values`);
  }
}

function equalsOf({ kind }: CellDef): CellEquals | null {
  return kind.kind === "signal" || kind.kind === "memo" ? kind.equals : null;
}
