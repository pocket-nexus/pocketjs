// Units: where the source of one unit is inside another, the cells that only some units
// have, and the way from a reaction to the cells it depends on.

import { unreachable } from "../support/assert.ts";
import type { ReactionId, TyId, UnitId } from "../support/ids.ts";
import type { Dialect } from "../hir/nodes.ts";
import type { CellKind, ChildSite, ChildVia, DepKey, DepStep, DepVia, MirProgram, UnitDef, UnitKind, UnitStorage } from "./nodes.ts";
import { phaseAtLeast } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";

export function checkUnits(cx: VerifyContext): void {
  const { units } = cx.program;
  for (const unit of units) {
    checkLexical(cx, unit);
    checkLink(cx, unit);
    checkStorage(cx, unit);
    checkChildren(cx, unit);
  }
  checkCells(cx);
  checkDependencies(cx);
}

function checkLexical(cx: VerifyContext, { id, name, kind, lexical }: UnitDef): void {
  const nested = isNested(kind);
  if (nested !== (lexical !== null)) cx.report("unit-lexical", `the ${kind} unit "${name}" has ${lexical === null ? "no" : "a"} lexical unit`);
  if (isInsideItself(cx.program, id)) cx.report("unit-lexical", `the unit "${name}" is its own lexical ancestor`);
}

/** The source of the unit is inside the source of another unit. */
function isNested(kind: UnitKind): boolean {
  switch (kind) {
    case "module":
    case "component":
      return false;
    case "branch":
    case "row":
    case "slot":
      return true;
    default:
      return unreachable(kind, "unit kind");
  }
}

function isInsideItself({ units }: MirProgram, id: UnitId): boolean {
  const seen = new Set<UnitId>();
  for (let at = units.get(id).lexical; at !== null && !seen.has(at); at = units.get(at).lexical) {
    if (at === id) return true;
    seen.add(at);
  }
  return false;
}

function checkLink(cx: VerifyContext, { id, name, lexical, link }: UnitDef): void {
  const { units, cells } = cx.program;
  const bad = (message: string) => cx.report("unit-link", message);
  const needed = lexical !== null && units.get(lexical).storage.kind !== "singleton";
  if (needed !== (link !== null)) bad(`the unit "${name}" has ${needed ? "no link to its lexical unit" : "a link, but no lexical unit with several instances"}`);
  if (link === null) return;
  const cell = cells.get(link);
  if (cell.kind.kind !== "link" || cell.unit !== id) bad(`the link of the unit "${name}" is "${cell.name}", which is not a link cell of the unit`);
  const ty = lexical === null ? null : cx.types.unitref(lexical);
  if (ty !== null && cell.ty !== ty) bad(`the link of the unit "${name}" has the type ${cx.show(cell.ty)}, not ${cx.show(ty)}`);
}

function checkStorage(cx: VerifyContext, { name, kind, storage }: UnitDef): void {
  const bad = (message: string) => cx.report("unit-storage", message);
  if (kind === "module" && storage.kind !== "singleton") bad(`the module unit "${name}" has the storage ${storage.kind}`);
  if (storage.kind === "pool" && !(Number.isSafeInteger(storage.capacity) && storage.capacity > 0)) bad(`the unit "${name}" has a pool of ${storage.capacity} instances`);
}

/** The number of instances that can be live at once. */
function instancesOf(storage: UnitStorage): number {
  switch (storage.kind) {
    case "singleton":
      return 1;
    case "pool":
      return storage.capacity;
    case "arena":
      return Infinity;
    default:
      return unreachable(storage, "unit storage");
  }
}

/** The way a unit of the kind is created below another one; null for a module, which has no parent. */
function viaOf(kind: UnitKind): ChildVia | null {
  switch (kind) {
    case "module":
      return null;
    case "component":
      return "child";
    case "branch":
    case "row":
    case "slot":
      return kind;
    default:
      return unreachable(kind, "unit kind");
  }
}

function checkChildren(cx: VerifyContext, { id, name, storage, children }: UnitDef): void {
  const counted = (child: UnitDef, { controller }: ChildSite) => controller !== null || instancesOf(child.storage) >= instancesOf(storage);
  for (const site of children) {
    const { controller, via } = site;
    const child = cx.program.units.get(site.unit);
    if (viaOf(child.kind) !== via) cx.report("child-site", `the unit "${name}" mounts the ${child.kind} unit "${child.name}" as a ${via}`);
    if (!counted(child, site)) cx.report("unit-storage", `each instance of "${name}" has one of "${child.name}", whose storage ${child.storage.kind} has room for fewer`);
    if (controller === null) continue;
    const reaction = cx.program.reactions.get(controller);
    if (reaction.role !== "region" || reaction.unit !== id) cx.report("child-site", `"${reaction.name}" is not a region reaction of the unit "${name}"`);
  }
}

function checkCells(cx: VerifyContext): void {
  const { phase, units, cells, reactions, dialect } = cx.program;
  for (const { name, info } of reactions) {
    if (info.dialect !== dialect) cx.report("dialect", `the reaction "${name}" is one of ${info.dialect} in a program of ${dialect}`);
  }
  const stateful = new Set<ReactionId>();
  for (const { id, name, unit, kind, ty } of cells) {
    const owner = units.get(unit);
    const only = dialectOf(kind);
    if (only !== null && only !== dialect) cx.report("dialect", `the cell "${name}" has the kind ${kind.kind}, which ${dialect} does not have`);
    switch (kind.kind) {
      case "link":
        if (owner.link !== id) cx.report("unit-link", `the link cell "${name}" is not the link of the unit "${owner.name}"`);
        break;
      case "rowItem":
        if (owner.kind !== "row") cx.report("row-item-cell", `the cell "${name}" holds the item of a row in the ${owner.kind} unit "${owner.name}"`);
        break;
      case "reactionState": {
        const bad = (message: string) => cx.report("reaction-state-cell", `the cell "${name}" holds the state of a reaction ${message}`);
        if (!phaseAtLeast(phase, "reactive-lowered")) bad(`in the phase ${phase}`);
        if (reactions.get(kind.reaction).unit !== unit) bad("of another unit");
        if (stateful.has(kind.reaction)) bad("that has another such cell");
        stateful.add(kind.reaction);
        break;
      }
      // A node that is not always mounted is an option.
      case "node": {
        const held = cx.types.get(ty);
        const handle = held.kind === "option" ? cx.types.get(held.inner) : held;
        if (handle.kind !== "noderef") cx.report("node-cell", `the cell "${name}" holds a UI node in the type ${cx.show(ty)}`);
        break;
      }
      case "signal":
      case "ref":
      case "reactive":
      case "memo":
      case "computed":
      case "plain":
      case "prop":
        break;
      default:
        return unreachable(kind, "cell kind");
    }
  }
}

/** The one dialect that has cells of the kind; null when both do. */
function dialectOf({ kind }: CellKind): Dialect | null {
  switch (kind) {
    case "signal":
    case "memo":
      return "solid";
    case "ref":
    case "reactive":
    case "computed":
      return "vue";
    case "plain":
    case "prop":
    case "node":
    case "link":
    case "rowItem":
    case "reactionState":
      return null;
    default:
      return unreachable(kind, "cell kind");
  }
}

// Dependencies

function checkDependencies(cx: VerifyContext): void {
  for (const { name, unit, mayRead, mayWrite } of cx.program.reactions) {
    for (const keys of [mayRead, mayWrite]) {
      // The position of a key is its bit in the mask, so each key has one position.
      const again = keys.find((key, i) => keys.findIndex((other) => sameKey(key, other)) !== i);
      if (again !== undefined) cx.report("dep-duplicate", `the reaction "${name}" lists one dependency on the cell "${cx.program.cells.get(again.cell).name}" twice`);
    }
    for (const key of [...mayRead, ...mayWrite]) {
      const cell = cx.program.cells.get(key.cell);
      const where = `the dependency of "${name}" on the cell "${cell.name}"`;
      const via = viaProblem(cx.program, unit, key);
      if (via !== null) cx.report("dep-via", `${where}: ${via}`);
      const path = pathProblem(cx, cell.ty, key.path);
      if (path !== null) cx.report("dep-path", `${where}: ${path}`);
    }
  }
}

function sameKey(a: DepKey, b: DepKey): boolean {
  const sameVia = a.via.kind === "up" ? b.via.kind === "up" && a.via.levels === b.via.levels : a.via.kind === b.via.kind;
  return a.cell === b.cell && sameVia && a.path.length === b.path.length && a.path.every((step, i) => sameStep(step, b.path[i]));
}

function sameStep(a: DepStep, b: DepStep | undefined): boolean {
  return a.kind === "field" ? b?.kind === "field" && a.name === b.name : a.kind === b?.kind;
}

function viaProblem(program: MirProgram, from: UnitId, { cell, via }: DepKey): string | null {
  const { unit } = program.cells.get(cell);
  switch (via.kind) {
    case "self":
      return unit === from ? null : "the cell is in another unit";
    case "up":
      return ancestorProblem(program, from, via, unit);
    case "singleton":
      return program.units.get(unit).storage.kind === "singleton" ? null : `the unit "${program.units.get(unit).name}" can have several instances`;
    // The reference is found at run time.
    case "dynamic":
      return null;
    default:
      return unreachable(via, "way to a cell");
  }
}

function ancestorProblem({ units }: MirProgram, from: UnitId, { levels }: Extract<DepVia, { readonly kind: "up" }>, target: UnitId): string | null {
  if (!Number.isInteger(levels) || levels < 1) return `a lexical ancestor is at least one link up, not ${levels}`;
  let at: UnitId | null = from;
  // A chain without a cycle has fewer links than there are units.
  for (let level = 0; level < levels && level < units.length && at !== null; level++) at = units.get(at).lexical;
  return at === target ? null : `the lexical ancestor ${levels} links up is ${at === null ? "missing" : `"${units.get(at).name}"`}`;
}

/** A path stops at an option, a union and a tuple: no step leads into one. */
function pathProblem(cx: VerifyContext, root: TyId, path: readonly DepStep[]): string | null {
  let at = root;
  for (const [i, step] of path.entries()) {
    switch (step.kind) {
      case "field": {
        const field = fieldOf(cx, at, step.name);
        if (field === undefined) return `${cx.show(at)} has no field "${step.name}"`;
        at = field;
        break;
      }
      case "elem":
      case "length": {
        const elem = cx.types.elementType(at);
        if (elem === undefined) return `${cx.show(at)} has no elements`;
        if (step.kind === "length") return i === path.length - 1 ? null : "a step follows the length of an array";
        at = elem;
        break;
      }
      default:
        return unreachable(step, "dependency step");
    }
  }
  return null;
}

function fieldOf(cx: VerifyContext, id: TyId, name: string): TyId | undefined {
  const ty = cx.types.get(id);
  if (ty.kind !== "object") return undefined;
  return cx.program.types.structs.tryGet(ty.shape)?.fields.find((field) => field.name === name)?.ty;
}
