// Cases of the rules about phases and capabilities.

import { type FnBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type { CapMode, MirPhase, Place } from "../../../microts/compiler/mir/nodes.ts";
import { type RtOpInfo, rtOpInfo } from "../../../microts/compiler/mir/rtops.ts";
import { idOf, type ModuleId } from "../../../microts/compiler/support/ids.ts";
import { erased } from "./verify-cases-state.ts";
import { type Case, type Kit, must } from "./verify-kit.ts";

/** Every operation as RT_OPS describes it, with some properties replaced. */
const rtInfo = (change: Partial<RtOpInfo>) => (name: Parameters<typeof rtOpInfo>[0]): RtOpInfo => ({ ...rtOpInfo(name), ...change });

export const PHASE_CASES: readonly Case[] = [
  {
    rule: "phase-operand",
    name: "a copy before ownership",
    says: 'an operand "copy" in the phase built',
    build: (k) => k.body((f) => f.eval(rv.use(op.copy(f.local(f.let(k.t.i32, rv.use(f.i32(1)))))))),
  },
  {
    rule: "phase-operand",
    name: "a read after ownership",
    says: 'an operand "read" in the phase owned',
    build: (k) => k.body((f) => f.eval(rv.use(f.read(f.let(k.t.i32, rv.use(f.i32(1)))))), { phase: "owned" }),
  },
  {
    rule: "phase-operand",
    name: "a copy nested in an index before ownership",
    says: 'an operand "copy" in the phase built',
    build: (k) =>
      k.body((f) => {
        const xs = f.let(k.t.array(k.t.i32), rv.array(k.t.i32, []));
        const i = f.let(k.t.i32, rv.use(f.i32(0)));
        f.eval(rv.use(f.read(xs, { kind: "index", index: op.copy(f.local(i)) })));
      }),
  },
  {
    rule: "phase-rvalue",
    name: "an await after the task lowering",
    says: '"await" in the phase tasks-lowered',
    build: (k) => k.body((f) => f.eval(rv.await({ kind: "flush" })), { phase: "tasks-lowered" }),
  },
  {
    rule: "phase-rvalue",
    name: "a clone before ownership",
    says: '"clone" in the phase built',
    build: (k) => k.body((f) => f.eval(rv.clone(f.str("a"), "borrowed-source"))),
  },
  {
    rule: "phase-place",
    name: "a cell base after the reactive lowering",
    says: 'a place with the base "cell" in the phase reactive-lowered',
    build: (k) => cellRead(k, "reactive-lowered", "cell"),
  },
  {
    rule: "phase-place",
    name: "a capability base before the reactive lowering",
    says: 'a place with the base "cap" in the phase view-lowered',
    build: (k) => cellRead(k, "view-lowered", "stored"),
  },
  {
    rule: "phase-downcast",
    name: "a downcast of a present option after ownership",
    says: 'a place with the projection "some" in the phase owned',
    build: (k) => k.body((f, p) => f.eval(rv.use(op.copy(f.local(must(p), proj.some)))), { params: [k.t.option(k.t.i32)], phase: "owned" }),
  },
  {
    rule: "phase-bind",
    name: "an arm that binds its payload before ownership",
    says: "an arm of a match binds locals in the phase repr-selected",
    build: (k) =>
      k.body((f, p) => f.match(f.local(must(p)), [{ pattern: { kind: "some" }, binds: [{ name: "x" }], body: () => {} }]), {
        params: [k.t.option(k.t.i32)],
        phase: "repr-selected",
      }),
  },
  {
    rule: "phase-unwrap",
    name: "an unwrap before ownership",
    says: "an unwrap in the phase built",
    build: (k) => k.body((f, p) => void f.unwrap(f.local(must(p)), { kind: "some" }, [{ name: "x" }], "assert-present"), { params: [k.t.option(k.t.i32)] }),
  },
  {
    rule: "phase-async",
    name: "an async function after the task lowering",
    says: "an async function in the phase tasks-lowered",
    build: (k) => {
      k.fn({ name: "f", async: true });
      return k.finish("tasks-lowered");
    },
  },
  {
    rule: "await-context",
    name: "an await in an ordinary function",
    says: "a function that is not async",
    build: (k) => k.body((f) => f.eval(rv.await({ kind: "flush" }))),
  },
  {
    rule: "phase-task",
    name: "a task without a resume function after the task lowering",
    says: 'the task "load" lacks a part of its lowered form',
    build: (k) => {
      taskOf(k, false);
      return k.finish("tasks-lowered", { resumeTask: k.dispatchEntry("resume") });
    },
  },
  {
    rule: "phase-task",
    name: "a task with a state sum before the task lowering",
    says: "has a part of a lowered form",
    build: (k) => {
      k.b.tasks.get(taskOf(k, true)).state = k.b.addSum("State", "task-state", []);
      return k.finish();
    },
  },
  {
    rule: "phase-rt",
    name: "an operation past its last phase",
    says: '"val.default" exists from built to view-lowered, not in the phase reactive-lowered',
    options: { rtInfo: rtInfo({ until: "view-lowered" }) },
    build: (k) => k.body((f) => f.eval(rv.rt("val.default", [], k.t.i32)), { phase: "reactive-lowered" }),
  },
  {
    rule: "phase-rt",
    name: "an operation before its first phase",
    says: "exists from reactive-lowered to owned",
    options: { rtInfo: rtInfo({ from: "reactive-lowered" }) },
    build: (k) => k.body((f) => f.eval(rv.rt("val.default", [], k.t.i32))),
  },
  {
    rule: "phase-entry",
    name: "tasks without a resume entry",
    says: "the entry resumeTask is not set",
    build: (k) => {
      const main = k.module();
      const task = k.b.tasks.get(k.b.addTask({ name: "load", unit: main, fn: k.fn({ name: "load", role: "task-start", params: k.self(main) }), result: k.t.unit }));
      task.state = k.b.addSum("State", "task-state", []);
      task.cell = k.plain(main, "state", k.t.sum(task.state));
      task.resume = k.fn({ name: "load.resume", role: "task-resume", params: k.self(main) });
      return k.finish("tasks-lowered");
    },
  },
  {
    rule: "phase-entry",
    name: "handlers without a handler entry",
    says: "the entry runHandler is not set",
    build: (k) => {
      const main = k.module();
      k.b.addHandler({ name: "press", unit: main, fn: k.fn({ name: "press", role: "handler", params: k.self(main) }), source: "press", event: "press" });
      return k.finish("view-lowered");
    },
  },
  {
    rule: "phase-entry",
    name: "reactions without a reaction entry",
    says: "the entry runReaction is not set",
    build: (k) => {
      k.reaction(k.module(), "effect");
      return k.finish("reactive-lowered");
    },
  },
];

export const CAPABILITY_CASES: readonly Case[] = [
  {
    rule: "capability",
    name: "a cell read without the capability of its unit",
    says: 'a place needs the capability "main" in the mode shared',
    build: (k) => {
      const c = k.plain(k.module(), "c", k.t.i32);
      return k.body((f) => f.eval(rv.use(op.read(f.cell(c, f.singleton(idOf(0)), "tracked")))));
    },
  },
  {
    rule: "capability",
    name: "a cell write with a shared capability",
    says: 'a place needs the capability "main" in the mode exclusive',
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.i32);
      k.uses(k.fn({ name: "f" }, (f) => f.assign(f.cell(c, f.singleton(main), "tracked"), rv.use(f.i32(1)))), [k.capOf(main), "shared"]);
      return k.finish();
    },
  },
  {
    rule: "capability",
    name: "a runtime operation that writes a cell",
    says: '"seq.clear" needs the capability "main" in the mode exclusive',
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.array(k.t.i32));
      k.uses(k.fn({ name: "f" }, (f) => f.eval(rv.rt("seq.clear", [op.read(f.cell(c, f.singleton(main), "tracked"))], k.t.unit))), [k.capOf(main), "shared"]);
      return k.finish();
    },
  },
  {
    rule: "capability",
    name: "a loop that writes the elements of a cell",
    says: 'a loop over mutable elements needs the capability "main" in the mode exclusive',
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.array(k.t.str));
      const f = k.fn({ name: "f" }, (f) =>
        f.forEach({ item: "x", binding: "mut", source: op.read(f.cell(c, f.singleton(main), "tracked")) }, (x) => f.assign(f.local(x), rv.use(f.str("a")))),
      );
      k.uses(f, [k.capOf(main), "shared"]);
      return k.finish();
    },
  },
  {
    rule: "capability",
    name: "a call that writes a cell",
    says: '"g" needs the capability "main" in the mode exclusive',
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.i32);
      const g = k.fn({ name: "g", params: [{ name: "x", ty: k.t.i32, binding: "mut" }] });
      k.uses(k.fn({ name: "f" }, (f) => f.eval(rv.call(g, [op.read(f.cell(c, f.singleton(main), "raw"))]))), [k.capOf(main), "shared"]);
      return k.finish();
    },
  },
  storedCase("a take of a cell", (f, place) => f.eval(rv.take(place))),
  storedCase("a replace of a cell", (f, place) => f.eval(rv.replace(place, f.i32(1)))),
  storedCase("a mutable reference to a cell", (f, place) => void f.letRef("mut", place)),
  {
    rule: "capability",
    name: "a notification without the scheduler",
    says: '"cell.notify" needs a capability the program does not have',
    build: (k) => notification(k, "exclusive"),
  },
  {
    rule: "capability",
    name: "a notification, which takes the unit from its cell",
    says: '"cell.notify" needs the capability "main" in the mode exclusive',
    build: (k) => {
      k.b.addCap("sched", { kind: "sched" });
      return notification(k, "shared");
    },
  },
  {
    rule: "capability",
    name: "a call of a function with a capability",
    says: '"g" needs the capability "ui"',
    build: (k) => {
      const g = k.fn({ name: "g" });
      k.uses(g, [k.b.addCap("ui", { kind: "ui" }), "exclusive"]);
      return k.body((f) => f.eval(rv.call(g)));
    },
  },
  {
    rule: "capability",
    name: "an operation of a service the program does not have",
    says: '"host.log" needs a capability the program does not have',
    build: (k) => k.body((f) => f.eval(rv.rt("host.log", [], k.t.unit))),
  },
  {
    rule: "capability",
    name: "an operation on the storage of a unit",
    says: '"unit.cast" needs the capability "main"',
    options: { rtInfo: rtInfo({ caps: [{ cap: "unit", mode: "exclusive" }] }) },
    build: (k) => erased(k, (f, operand, main) => void f.let(k.t.unitref(main), rv.rt("unit.cast", [operand], k.t.unitref(main), { statics: [{ kind: "unit", unit: main }] }))),
  },
  {
    rule: "capability",
    name: "an extern function without its module",
    says: 'an extern function needs the capability "store" in the mode exclusive',
    build: (k) => {
      k.b.declareExternFn(k.b.addExtern(idOf<ModuleId>(1), "store"), { name: "load", ret: k.t.unit });
      return k.finish();
    },
  },
  {
    rule: "capability",
    name: "a capability listed twice",
    says: 'the capability "ui" is listed twice',
    build: (k) => {
      const ui = k.b.addCap("ui", { kind: "ui" });
      k.uses(k.fn({ name: "f" }), [ui, "shared"], [ui, "exclusive"]);
      return k.finish();
    },
  },
];

/** A use of the stored cell `c` by a function that holds its capability shared. */
function storedCase(name: string, use: (f: FnBuilder, place: Place) => void): Case {
  return {
    rule: "capability",
    name,
    says: 'a place needs the capability "main" in the mode exclusive',
    build: (k) => {
      const main = k.module();
      const c = k.plain(main, "c", k.t.i32);
      k.uses(k.fn({ name: "f" }, (f) => use(f, f.stored(c, f.singleton(main)))), [k.capOf(main), "shared"]);
      return k.finish("reactive-lowered");
    },
  };
}

/** A notification of a cell, by a function with the scheduler, if there is one, and the unit in the given mode. */
function notification(k: Kit, mode: CapMode) {
  const main = k.module();
  const c = k.plain(main, "c", k.t.i32);
  const sched = [...k.b.caps].find((cap) => cap.kind.kind === "sched");
  const f = k.fn({ name: "f" }, (f) => f.eval(rv.rt("cell.notify", [f.singleton(main)], k.t.unit, { statics: [{ kind: "cell", cell: c }] })));
  k.uses(f, ...(sched === undefined ? [] : [[sched.id, "exclusive"] as const]), [k.capOf(main), mode]);
  return k.finish();
}

function cellRead(k: Kit, phase: MirPhase, how: "cell" | "stored") {
  const main = k.module();
  const c = k.plain(main, "c", k.t.i32);
  k.uses(k.fn({ name: "f" }, (f) => f.eval(rv.use(op.read(how === "cell" ? f.cell(c, f.singleton(main), "raw") : f.stored(c, f.singleton(main)))))), [k.capOf(main), "shared"]);
  return k.finish(phase);
}

function taskOf(k: Kit, async: boolean) {
  const unit = k.module();
  return k.b.addTask({ name: "load", unit, fn: k.fn({ name: "load", role: "task-start", params: k.self(unit), async }), result: k.t.unit });
}
