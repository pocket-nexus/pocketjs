// The relations between the program tables: units and their members, capabilities and
// what they stand for, cells and reactions, functions and the slots that call them.

import type { AnyId, FnId, TyId, UnitId } from "../support/ids.ts";
import type { CapKind, CellDef, CellEquals, MirFnRole, MirProgram, UnitDef } from "./nodes.ts";
import { phaseAtLeast } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";

export function checkTables(cx: VerifyContext): void {
  checkUnitTree(cx);
  checkMembers(cx);
  checkCaps(cx);
  checkDerivedCells(cx);
  checkSlots(cx);
  checkBodies(cx);
  checkNames(cx);
}

// Units

function checkUnitTree(cx: VerifyContext): void {
  const { units, reactions } = cx.program;
  const bad = (message: string) => cx.report("unit-tree", message);
  for (const [id, unit] of units.entries()) {
    const { name, parent } = unit;
    if ((unit.kind === "module") !== (parent === null)) bad(`the ${unit.kind} unit "${name}" ${parent === null ? "has no" : "has a"} parent`);
    const listed = parent === null || units.get(parent.unit).children.some((site) => site.unit === id && site.via === parent.via);
    if (!listed) bad(`the parent of the unit "${name}" does not list it as a ${parent.via}`);
    for (const site of unit.children) {
      const child = units.get(site.unit);
      if (child.parent?.unit !== id || child.parent.via !== site.via) bad(`the unit "${name}" lists "${child.name}", which has another parent`);
      if (site.controller === null) continue;
      const controller = reactions.get(site.controller);
      if (controller.role !== "region" || controller.unit !== id) bad(`"${controller.name}" is not a region reaction of the unit "${name}"`);
    }
    if (isOwnAncestor(cx.program, id)) bad(`the unit "${name}" is its own ancestor`);
  }
}

function isOwnAncestor({ units }: MirProgram, id: UnitId): boolean {
  const seen = new Set<UnitId>();
  for (let at = units.get(id).parent; at !== null && !seen.has(at.unit); at = units.get(at.unit).parent) {
    if (at.unit === id) return true;
    seen.add(at.unit);
  }
  return false;
}

function checkMembers(cx: VerifyContext): void {
  const { units, cells, reactions, tasks } = cx.program;
  checkMembersOf(cx, "cell", cells.entries(), (unit) => unit.cells);
  checkMembersOf(cx, "reaction", reactions.entries(), (unit) => unit.reactions);
  checkMembersOf(cx, "task", tasks.entries(), (unit) => unit.tasks);
  for (const [id, { name, cells: own, reactions: run, tasks: async }] of units.entries()) {
    const foreign = [...own.map((c) => cells.get(c)), ...run.map((r) => reactions.get(r)), ...async.map((t) => tasks.get(t))].filter((m) => m.unit !== id);
    for (const member of foreign) cx.report("unit-member", `the unit "${name}" lists "${member.name}", which belongs to another unit`);
  }
}

function checkMembersOf<I extends AnyId>(
  cx: VerifyContext,
  what: string,
  members: Iterable<readonly [I, { readonly name: string; readonly unit: UnitId }]>,
  listOf: (unit: UnitDef) => readonly I[],
): void {
  for (const [id, member] of members) {
    const unit = cx.program.units.get(member.unit);
    const times = listOf(unit).filter((listed) => listed === id).length;
    if (times !== 1) cx.report("unit-member", `the unit "${unit.name}" lists its ${what} "${member.name}" ${times} times`);
  }
}

// Capabilities

function checkCaps(cx: VerifyContext): void {
  const { caps, units, externs } = cx.program;
  const bad = (message: string) => cx.report("cap-owner", message);
  for (const [id, { name, cap }] of units.entries()) {
    const { kind } = caps.get(cap);
    if (kind.kind !== "unit" || kind.unit !== id) bad(`the capability of the unit "${name}" stands for something else`);
  }
  for (const { name, cap, module } of externs) {
    const { kind } = caps.get(cap);
    if (kind.kind !== "extern" || kind.module !== module) bad(`the capability of the extern module "${name}" stands for something else`);
  }
  const services = new Set<CapKind["kind"]>();
  for (const [id, { name, kind }] of caps.entries()) {
    if (kind.kind === "unit") {
      if (units.get(kind.unit).cap !== id) bad(`the unit "${units.get(kind.unit).name}" does not use its capability "${name}"`);
    } else if (kind.kind === "extern") {
      if (!externs.some((extern) => extern.cap === id)) bad(`no extern module uses the capability "${name}"`);
    } else {
      if (services.has(kind.kind)) bad(`"${name}" is a second capability of the kind ${kind.kind}`);
      services.add(kind.kind);
    }
  }
}

// Cells and reactions

function checkDerivedCells(cx: VerifyContext): void {
  const { cells, reactions, fns } = cx.program;
  const bad = (message: string) => cx.report("derived-cell", message);
  const computes = new Map<AnyId, CellDef>();
  for (const cell of cells) {
    if (cell.kind.kind !== "memo" && cell.kind.kind !== "computed") continue;
    const reaction = reactions.get(cell.kind.reaction);
    const other = computes.get(reaction.id);
    computes.set(reaction.id, cell);
    if (other !== undefined) bad(`the reaction "${reaction.name}" computes both "${other.name}" and "${cell.name}"`);
    if (reaction.role !== "memo") bad(`the cell "${cell.name}" is computed by "${reaction.name}", a reaction of the role ${reaction.role}`);
    if (reaction.unit !== cell.unit) bad(`the cell "${cell.name}" and the reaction that computes it are in different units`);
    if (fns.get(reaction.body).ret !== cell.ty) bad(`the cell "${cell.name}" and the function that computes it have different types`);
  }
  for (const [id, { name, role }] of reactions.entries()) {
    if (role === "memo" && !computes.has(id)) bad(`no cell holds the value of the memo reaction "${name}"`);
  }
}

// Functions

interface Slot {
  readonly role: MirFnRole;
  readonly ret: TyId;
  /** The unit whose instance the function takes the reference of. */
  readonly unit?: UnitId;
}

function checkSlots(cx: VerifyContext): void {
  const { program, types: t } = cx;
  const bad = (message: string) => cx.report("slot-fn", message);
  const expect = (id: FnId | null, slot: string, { role, ret, unit }: Slot) => {
    if (id === null) return;
    const fn = program.fns.get(id);
    if (fn.role !== role) bad(`${slot} is "${fn.name}", a function of the role ${fn.role} and not ${role}`);
    if (fn.ret !== ret) bad(`${slot} is "${fn.name}", which returns ${cx.show(fn.ret)} and not ${cx.show(ret)}`);
    const own = unit === undefined ? null : t.unitref(unit);
    if (own !== null && !fn.params.some((param) => fn.locals.get(param).ty === own)) bad(`${slot} is "${fn.name}", which has no parameter of the type ${cx.show(own)}`);
  };
  const { init, unmount, runReaction, runHandler, resumeTask } = program.entry;
  const entry: Slot = { role: "entry", ret: t.unit };
  expect(init, "the entry init", entry);
  expect(unmount, "the entry unmount", entry);
  expect(runReaction, "the entry runReaction", entry);
  expect(runHandler, "the entry runHandler", entry);
  expect(resumeTask, "the entry resumeTask", entry);
  for (const [id, unit] of program.units.entries()) {
    expect(unit.setup, `the setup of the unit "${unit.name}"`, { role: "unit-setup", ret: t.unitref(id) });
    expect(unit.dispose, `the dispose of the unit "${unit.name}"`, { role: "unit-dispose", ret: t.unit, unit: id });
  }
  for (const reaction of program.reactions) {
    // The rule "derived-cell" compares the type a memo body returns with the cell.
    const ret = reaction.role === "memo" ? program.fns.get(reaction.body).ret : t.unit;
    expect(reaction.body, `the body of the reaction "${reaction.name}"`, { role: "reaction", ret, unit: reaction.unit });
  }
  for (const handler of program.handlers) expect(handler.fn, `the function of the handler "${handler.name}"`, { role: "handler", ret: t.unit, unit: handler.unit });
  for (const task of program.tasks) {
    const { async, ret } = program.fns.get(task.fn);
    const lowered = phaseAtLeast(program.phase, "tasks-lowered");
    if (!lowered && !async) bad(`the function of the task "${task.name}" is not async`);
    expect(task.fn, `the function of the task "${task.name}"`, { role: "task-start", ret: lowered ? ret : task.result });
    expect(task.resume, `the resume function of the task "${task.name}"`, { role: "task-resume", ret: t.unit, unit: task.unit });
  }
  for (const cell of program.cells) {
    const equals = equalsOf(cell);
    if (equals?.kind !== "fn") continue;
    const fn = program.fns.get(equals.fn);
    const fits = fn.ret === t.bool && fn.params.length === 2 && fn.params.every((param) => fn.locals.get(param).ty === cell.ty);
    if (!fits) bad(`the equality function "${fn.name}" of the cell "${cell.name}" does not compare two of its values`);
  }
}

function equalsOf({ kind }: CellDef): CellEquals | null {
  return kind.kind === "signal" || kind.kind === "memo" ? kind.equals : null;
}

function checkBodies(cx: VerifyContext): void {
  const { fns, externs } = cx.program;
  for (const [id, fn] of fns.entries()) {
    const isExtern = fn.role === "extern";
    if (isExtern !== (fn.body === null)) cx.report("fn-body", `a function of the role ${fn.role} ${isExtern ? "has a" : "has no"} body`, fn);
    const owners = externs.flatMap((extern) => extern.fns).filter((listed) => listed === id).length;
    const expected = isExtern ? 1 : 0;
    if (owners !== expected) cx.report("extern-fn", `a function of the role ${fn.role} is listed ${owners} times by the extern modules`, fn);
  }
}

// Names

function checkNames(cx: VerifyContext): void {
  const { types, exports } = cx.program;
  const { structs, enums, unions, newtypes, sums } = types;
  const distinct = (names: Iterable<string>, what: string) => {
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) cx.report("duplicate-name", `two ${what} have the name "${name}"`);
      seen.add(name);
    }
  };
  distinct(namesOf(structs.values()), "structs");
  distinct(namesOf(enums.values()), "enums");
  distinct(namesOf(unions.values()), "unions");
  distinct(namesOf(newtypes.values()), "newtypes");
  distinct(namesOf(sums), "sums");
  distinct(namesOf(exports), "exports");
  for (const { name, fields } of structs.values()) distinct(namesOf(fields), `fields of the struct "${name}"`);
  for (const { name, variantNames } of enums.values()) distinct(variantNames, `variants of the enum "${name}"`);
  for (const { name, variantNames } of unions.values()) distinct(variantNames, `variants of the union "${name}"`);
  for (const { name, variants } of sums) {
    distinct(namesOf(variants), `variants of the sum "${name}"`);
    for (const variant of variants) distinct(namesOf(variant.fields), `fields of the variant "${name}::${variant.name}"`);
  }
}

function* namesOf(entries: Iterable<{ readonly name: string }>): Generator<string> {
  for (const { name } of entries) yield name;
}
