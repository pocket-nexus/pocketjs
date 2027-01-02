// The relations between the program tables: units and their members, capabilities and
// what they stand for, derived cells and the reactions that compute them, names.

import type { AnyId, UnitId } from "../support/ids.ts";
import type { CapKind, CellDef, MirFn, UnitDef } from "./nodes.ts";
import { checkBoxes } from "./verify-boxes.ts";
import { checkSlots } from "./verify-slots.ts";
import { checkStatics } from "./verify-static.ts";
import { checkInputEvents } from "./verify-types.ts";
import { checkUnits } from "./verify-units.ts";
import type { VerifyContext } from "./verify-report.ts";

export function checkTables(cx: VerifyContext): void {
  checkUnits(cx);
  checkMembers(cx);
  checkCaps(cx);
  checkDerivedCells(cx);
  checkSlots(cx);
  checkBodies(cx);
  checkNames(cx);
  checkInputEvents(cx);
  checkBoxes(cx);
  // A static of a type without a layout has no parts to compare with.
  if (!cx.has("type-layout")) checkStatics(cx);
  checkExports(cx);
}

// Members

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
  for (const [i, { name, cap, module }] of externs.entries()) {
    if (externs.findIndex((other) => other.module === module) !== i) bad(`"${name}" is a second entry for the module ${module}`);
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

function checkBodies(cx: VerifyContext): void {
  const { fns, externs } = cx.program;
  for (const [id, fn] of fns.entries()) {
    const isExtern = fn.role === "extern";
    if (fn.body === null) checkBodyless(cx, fn);
    if (isExtern !== (fn.body === null)) cx.report("fn-body", `a function of the role ${fn.role} ${isExtern ? "has a" : "has no"} body`, fn);
    const owners = externs.flatMap((extern) => extern.fns).filter((listed) => listed === id).length;
    const expected = isExtern ? 1 : 0;
    if (owners !== expected) cx.report("extern-fn", `a function of the role ${fn.role} is listed ${owners} times by the extern modules`, fn);
  }
}

/** Without a body the parameters are all the locals there are. */
function checkBodyless(cx: VerifyContext, fn: MirFn): void {
  for (const id of fn.locals.ids()) {
    const times = fn.params.filter((param) => param === id).length;
    if (times !== 1) cx.report("local-declaration", `the local _${id} of a function without a body is ${times} times a parameter`, fn);
  }
}

// Exports

/** The host names a cell without an instance. */
function checkExports(cx: VerifyContext): void {
  const { exports, cells, units } = cx.program;
  const bad = (message: string) => cx.report("export-state", message);
  for (const entry of exports) {
    if (entry.kind !== "state") continue;
    const { unit, kind } = cells.get(entry.cell);
    if (units.get(unit).storage.kind !== "singleton") bad(`the exported cell "${entry.name}" is in the unit "${units.get(unit).name}", which can have several instances`);
    if (entry.writable && (kind.kind === "memo" || kind.kind === "computed")) bad(`the exported cell "${entry.name}" holds a computed value and is writable`);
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
