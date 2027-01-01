// Units: where the source of one unit is inside another, the cells that only some units
// have, and the way from a reaction to the cells it depends on.

import { unreachable } from "../support/assert.ts";
import type { TyId, UnitId } from "../support/ids.ts";
import type { DepKey, DepStep, DepVia, MirProgram, UnitDef, UnitKind } from "./nodes.ts";
import { phaseAtLeast } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";

export function checkUnits(cx: VerifyContext): void {
  const { units } = cx.program;
  for (const unit of units) {
    checkLexical(cx, unit);
    checkLink(cx, unit);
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

function checkChildren(cx: VerifyContext, { id, name, children }: UnitDef): void {
  for (const { controller } of children) {
    if (controller === null) continue;
    const reaction = cx.program.reactions.get(controller);
    if (reaction.role !== "region" || reaction.unit !== id) cx.report("child-site", `"${reaction.name}" is not a region reaction of the unit "${name}"`);
  }
}

function checkCells(cx: VerifyContext): void {
  const { phase, units, cells, reactions } = cx.program;
  for (const { id, name, unit, kind } of cells) {
    const owner = units.get(unit);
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
        break;
      }
      case "signal":
      case "ref":
      case "reactive":
      case "memo":
      case "computed":
      case "plain":
      case "prop":
      case "node":
        break;
      default:
        return unreachable(kind, "cell kind");
    }
  }
}

// Dependencies

function checkDependencies(cx: VerifyContext): void {
  for (const { name, unit, mayRead, mayWrite } of cx.program.reactions) {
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
