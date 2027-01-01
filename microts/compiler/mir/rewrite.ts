// The mutating half of visit.ts.

import { unreachable } from "../support/assert.ts";
import type { MirBlock, MirStmt, MirWait, Operand, Place, PlaceBase, Projection, Rvalue } from "./nodes.ts";
import { accessOf, forEachNestedBlock, type PlaceAccess } from "./walk.ts";

interface Mapper {
  operand(operand: Operand): Operand;
  place(place: Place, access: PlaceAccess): Place;
}

/**
 * Replaces every operand of a statement. `fn` receives an operand whose place has its
 * nested operands replaced already; its result is not visited again.
 */
export function mapOperands(stmt: MirStmt, fn: (operand: Operand) => Operand): void {
  mapStmt(stmt, operandMapper(fn));
}

/** Replaces every place of a statement, in the order and with the access of `forEachPlace`. */
export function mapPlaces(stmt: MirStmt, fn: (place: Place, access: PlaceAccess) => Place): void {
  mapStmt(stmt, placeMapper(fn));
}

/** Replaces the rvalue of a `let`, `assign` or `eval`. */
export function mapRvalues(stmt: MirStmt, fn: (value: Rvalue) => Rvalue): void {
  switch (stmt.kind) {
    case "let":
      if (stmt.value !== null) stmt.value = fn(stmt.value);
      return;
    case "assign":
    case "eval":
      stmt.value = fn(stmt.value);
      return;
    case "if":
    case "match":
    case "loop":
    case "forRange":
    case "forEach":
    case "block":
    case "break":
    case "continue":
    case "return":
    case "trap":
      return;
    default:
      return unreachable(stmt, "statement");
  }
}

/** `mapOperands` for an rvalue outside a statement: returns the new rvalue. */
export function mapRvalueOperands(value: Rvalue, fn: (operand: Operand) => Operand): Rvalue {
  return mapRvalue(value, operandMapper(fn));
}

/** `mapPlaces` for an rvalue outside a statement: returns the new rvalue. */
export function mapRvaluePlaces(value: Rvalue, fn: (place: Place, access: PlaceAccess) => Place): Rvalue {
  return mapRvalue(value, placeMapper(fn));
}

/**
 * Rewrites a block in place. The blocks inside a statement are rewritten before `fn`
 * receives it. A list replaces the statement with several, null deletes it. What `fn`
 * returns is not visited again.
 */
export function rewriteBlock(block: MirBlock, fn: (stmt: MirStmt) => MirStmt | readonly MirStmt[] | null): void {
  const out: MirStmt[] = [];
  for (const stmt of block.stmts) {
    forEachNestedBlock(stmt, (nested) => rewriteBlock(nested, fn));
    const result = fn(stmt);
    if (result === null) continue;
    if ("kind" in result) out.push(result);
    else for (const replacement of result) out.push(replacement);
  }
  block.stmts = out;
}

function operandMapper(fn: (operand: Operand) => Operand): Mapper {
  const mapper: Mapper = {
    operand: (operand) => fn(operand.kind === "const" ? operand : { kind: operand.kind, place: mapInsidePlace(operand.place, mapper) }),
    place: (place) => mapInsidePlace(place, mapper),
  };
  return mapper;
}

function placeMapper(fn: (place: Place, access: PlaceAccess) => Place): Mapper {
  const mapper: Mapper = {
    operand: (operand) => (operand.kind === "const" ? operand : { kind: operand.kind, place: mapper.place(operand.place, accessOf(operand)) }),
    place: (place, access) => fn(mapInsidePlace(place, mapper), access),
  };
  return mapper;
}

function mapStmt(stmt: MirStmt, m: Mapper): void {
  switch (stmt.kind) {
    case "let":
      if (stmt.value !== null) stmt.value = mapRvalue(stmt.value, m);
      return;
    case "assign":
      stmt.value = mapRvalue(stmt.value, m);
      stmt.place = m.place(stmt.place, "write");
      return;
    case "eval":
      stmt.value = mapRvalue(stmt.value, m);
      return;
    case "if":
      stmt.cond = m.operand(stmt.cond);
      return;
    case "match":
      stmt.scrutinee = m.place(stmt.scrutinee, "read");
      return;
    case "forRange":
      stmt.from = m.operand(stmt.from);
      stmt.to = m.operand(stmt.to);
      return;
    case "forEach":
      stmt.source = m.place(stmt.source, "read");
      return;
    case "return":
      if (stmt.value !== null) stmt.value = m.operand(stmt.value);
      return;
    case "loop":
    case "block":
    case "break":
    case "continue":
    case "trap":
      return;
    default:
      return unreachable(stmt, "statement");
  }
}

function mapRvalue(value: Rvalue, m: Mapper): Rvalue {
  switch (value.kind) {
    case "use":
    case "unary":
    case "cast":
    case "clone":
      return { ...value, value: m.operand(value.value) };
    case "binary": {
      const left = m.operand(value.left);
      return { ...value, left, right: m.operand(value.right) };
    }
    case "aggregate":
      return { ...value, fields: value.fields.map(({ name, value }) => ({ name, value: m.operand(value) })) };
    case "array":
      return { ...value, items: value.items.map((item) => m.operand(item)) };
    case "call":
    case "rt":
      return { ...value, args: value.args.map((arg) => m.operand(arg)) };
    case "await":
      return { ...value, wait: mapWait(value.wait, m) };
    case "ref":
      return { ...value, place: m.place(value.place, value.mutable ? "borrowMut" : "borrow") };
    default:
      return unreachable(value, "rvalue");
  }
}

function mapWait(wait: MirWait, m: Mapper): MirWait {
  switch (wait.kind) {
    case "frames":
      return { ...wait, count: m.operand(wait.count) };
    case "after":
      return { ...wait, ms: m.operand(wait.ms) };
    case "until":
      return { ...wait, args: wait.args.map((arg) => m.operand(arg)) };
    case "task":
    case "join":
      return { ...wait, task: m.operand(wait.task) };
    case "all":
    case "any":
      return { ...wait, members: wait.members.map((member) => mapWait(member, m)) };
    case "flush":
      return wait;
    default:
      return unreachable(wait, "wait");
  }
}

function mapInsidePlace({ base, proj, ty }: Place, m: Mapper): Place {
  return { base: mapBase(base, m), proj: proj.map((step) => mapStep(step, m)), ty };
}

function mapBase(base: PlaceBase, m: Mapper): PlaceBase {
  switch (base.kind) {
    case "cell":
      return { ...base, instance: m.operand(base.instance) };
    case "local":
    case "cap":
    case "static":
      return base;
    default:
      return unreachable(base, "place base");
  }
}

function mapStep(step: Projection, m: Mapper): Projection {
  switch (step.kind) {
    case "index":
      return { ...step, index: m.operand(step.index) };
    case "unit":
      return { ...step, instance: m.operand(step.instance) };
    case "field":
    case "tupleField":
    case "variant":
    case "some":
    case "inner":
    case "cell":
      return step;
    default:
      return unreachable(step, "projection");
  }
}
