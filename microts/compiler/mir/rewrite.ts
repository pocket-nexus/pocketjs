// The mutating half of visit.ts.

import { assert, unreachable } from "../support/assert.ts";
import type { MatchBind, MirBlock, MirStmt, MirWait, Operand, Place, PlaceBase, Projection, Rvalue } from "./nodes.ts";
import { isAtom } from "./place.ts";
import { accessOf, accessOfBinds, accessOfTarget, bindsOf, forEachNestedBlock, type LocalTable, type PlaceAccess } from "./walk.ts";

/** Both functions receive a node whose nested operands and places are mapped already. */
interface Mapper {
  operand(operand: Operand): Operand;
  place(place: Place, access: PlaceAccess): Place;
  /** The access to a place whose parts the binds receive. */
  bound(binds: readonly MatchBind[]): PlaceAccess;
}

const readOnly = (): PlaceAccess => "read";

/**
 * Replaces every operand of a statement. `fn` receives an operand whose place has its
 * nested operands replaced already; its result is not visited again.
 */
export function mapOperands(stmt: MirStmt, fn: (operand: Operand) => Operand): void {
  mapStmt(stmt, operandMapper(fn));
}

/**
 * Replaces every place of a statement, in the order and with the access of
 * `forEachPlace`. `fn` is the function the statement is in. A local inside a place has
 * to stay an atom (`isAtom`).
 */
export function mapPlaces(stmt: MirStmt, fn: LocalTable, map: (place: Place, access: PlaceAccess) => Place): void {
  mapStmt(stmt, placeMapper(map, (binds) => accessOfBinds(binds, fn)));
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
    case "unwrap":
    case "loop":
    case "forRange":
    case "forEach":
    case "sortBy":
    case "block":
    case "break":
    case "continue":
    case "return":
    case "trap":
    case "note":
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
  return mapRvalue(value, placeMapper(fn, readOnly));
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
  return { operand: fn, place: (place) => place, bound: readOnly };
}

function placeMapper(fn: Mapper["place"], bound: Mapper["bound"]): Mapper {
  return { operand: (operand) => operand, place: fn, bound };
}

function mapStmt(stmt: MirStmt, m: Mapper): void {
  switch (stmt.kind) {
    case "let":
      if (stmt.value !== null) stmt.value = mapRvalue(stmt.value, m);
      return;
    case "assign": {
      const place = mapInsidePlace(stmt.place, m);
      stmt.value = mapRvalue(stmt.value, m);
      stmt.place = m.place(place, accessOfTarget(stmt.value));
      return;
    }
    case "eval":
      stmt.value = mapRvalue(stmt.value, m);
      return;
    case "if":
      stmt.cond = mapOperand(stmt.cond, m);
      return;
    case "match":
      stmt.scrutinee = mapPlace(stmt.scrutinee, m.bound(bindsOf(stmt)), m);
      return;
    case "unwrap":
      stmt.place = mapPlace(stmt.place, m.bound(bindsOf(stmt)), m);
      return;
    case "forRange":
      stmt.from = mapOperand(stmt.from, m);
      stmt.to = mapOperand(stmt.to, m);
      return;
    case "forEach":
      stmt.source = mapOperand(stmt.source, m);
      return;
    case "sortBy":
      stmt.target = mapPlace(stmt.target, "borrowMut", m);
      return;
    case "return":
      if (stmt.value !== null) stmt.value = mapOperand(stmt.value, m);
      return;
    case "trap":
      if (stmt.message !== null) stmt.message = mapOperand(stmt.message, m);
      return;
    case "note":
      stmt.place = mapPlace(stmt.place, "read", m);
      return;
    case "loop":
    case "block":
    case "break":
    case "continue":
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
      return { ...value, value: mapOperand(value.value, m) };
    case "binary": {
      const left = mapOperand(value.left, m);
      return { ...value, left, right: mapOperand(value.right, m) };
    }
    case "aggregate":
      return { ...value, fields: value.fields.map(({ name, value }) => ({ name, value: mapOperand(value, m) })) };
    case "array":
      return { ...value, items: value.items.map((item) => mapOperand(item, m)) };
    case "call":
    case "rt":
      return { ...value, args: value.args.map((arg) => mapOperand(arg, m)) };
    case "await":
      return { ...value, wait: mapWait(value.wait, m) };
    case "ref":
      return { ...value, place: mapPlace(value.place, value.mutable ? "borrowMut" : "borrow", m) };
    case "take":
      return { ...value, place: mapPlace(value.place, "readWrite", m) };
    case "replace": {
      const place = mapInsidePlace(value.place, m);
      const stored = mapOperand(value.value, m);
      return { ...value, place: m.place(place, "readWrite"), value: stored };
    }
    default:
      return unreachable(value, "rvalue");
  }
}

function mapWait(wait: MirWait, m: Mapper): MirWait {
  switch (wait.kind) {
    case "frames":
      return { ...wait, count: mapOperand(wait.count, m) };
    case "after":
      return { ...wait, ms: mapOperand(wait.ms, m) };
    case "until":
      return { ...wait, args: wait.args.map((arg) => mapOperand(arg, m)) };
    case "task":
    case "join":
      return { ...wait, task: mapOperand(wait.task, m) };
    case "all":
    case "any":
      return { ...wait, members: wait.members.map((member) => mapWait(member, m)) };
    case "animation":
      return { ...wait, animation: mapOperand(wait.animation, m) };
    case "request":
      return { ...wait, request: mapOperand(wait.request, m) };
    case "flush":
      return wait;
    default:
      return unreachable(wait, "wait");
  }
}

function mapOperand(operand: Operand, m: Mapper): Operand {
  if (operand.kind === "const") return m.operand(operand);
  return m.operand({ kind: operand.kind, place: mapPlace(operand.place, accessOf(operand), m) });
}

function mapPlace(place: Place, access: PlaceAccess, m: Mapper): Place {
  return m.place(mapInsidePlace(place, m), access);
}

/** An operand inside a place. A mapping that replaces one by something other than an atom breaks the place. */
function mapAtom(operand: Operand, m: Mapper): Operand {
  const mapped = mapOperand(operand, m);
  assert(isAtom(mapped), "a mapping replaced an operand inside a place by one that is not a constant or an unprojected local");
  return mapped;
}

function mapInsidePlace(place: Place, m: Mapper): Place {
  return { ...place, base: mapBase(place.base, m), proj: place.proj.map((step) => mapStep(step, m)) };
}

function mapBase(base: PlaceBase, m: Mapper): PlaceBase {
  switch (base.kind) {
    case "cell":
      return { ...base, instance: mapAtom(base.instance, m) };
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
      return { ...step, index: mapAtom(step.index, m) };
    case "unit":
      return { ...step, instance: mapAtom(step.instance, m) };
    case "field":
    case "tupleField":
    case "variant":
    case "variantField":
    case "some":
    case "inner":
    case "cell":
      return step;
    default:
      return unreachable(step, "projection");
  }
}
