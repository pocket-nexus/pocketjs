// The read-only half of visit.ts.

import { unreachable } from "../support/assert.ts";
import type { FnId, MirLocalId } from "../support/ids.ts";
import type { MirBlock, MirFn, MirStmt, MirWait, Operand, Place, Projection, Rvalue } from "./nodes.ts";
import type { RtOp } from "./rtops.ts";

/**
 * "read" covers the operand modes `read` and `copy`, the scrutinee of a `match` and the
 * source of a `forEach` (the item's binding says what the loop does with the elements).
 */
export type PlaceAccess = "read" | "move" | "write" | "borrow" | "borrowMut";

interface Visitor {
  operand(operand: Operand): void;
  place(place: Place, access: PlaceAccess): void;
}

const ignore = () => {};

/** Every operand of a statement or rvalue, nested ones included. */
export function forEachOperand(node: Rvalue | MirStmt, fn: (operand: Operand) => void): void {
  visitNode(node, { operand: fn, place: ignore });
}

/** Every place of a statement or rvalue with the way it is used, nested ones included. */
export function forEachPlace(node: Rvalue | MirStmt, fn: (place: Place, access: PlaceAccess) => void): void {
  visitNode(node, { operand: ignore, place: fn });
}

/** The operands nested in a place. */
export function forEachOperandInPlace(place: Place, fn: (operand: Operand) => void): void {
  visitInsidePlace(place, { operand: fn, place: ignore });
}

/** Every statement of a block and of the blocks nested in it, a statement before its blocks. */
export function forEachStmt(block: MirBlock, fn: (stmt: MirStmt) => void): void {
  for (const stmt of block.stmts) {
    fn(stmt);
    forEachNestedBlock(stmt, (nested) => forEachStmt(nested, fn));
  }
}

/** The statements of a block itself. */
export function forEachStmtShallow(block: MirBlock, fn: (stmt: MirStmt) => void): void {
  for (const stmt of block.stmts) fn(stmt);
}

/** The blocks directly inside a statement, in source order. */
export function forEachNestedBlock(stmt: MirStmt, fn: (block: MirBlock) => void): void {
  switch (stmt.kind) {
    case "if":
      fn(stmt.then);
      if (stmt.else !== null) fn(stmt.else);
      return;
    case "match":
      for (const arm of stmt.arms) fn(arm.body);
      return;
    case "loop":
    case "forRange":
    case "forEach":
    case "block":
      fn(stmt.body);
      return;
    case "let":
    case "assign":
    case "eval":
    case "break":
    case "continue":
    case "return":
    case "trap":
      return;
    default:
      return unreachable(stmt, "statement");
  }
}

/** The locals a statement declares: those of a `let` and the loop variables. */
export function forEachDeclaredLocal(stmt: MirStmt, fn: (local: MirLocalId) => void): void {
  switch (stmt.kind) {
    case "let":
    case "forRange":
      fn(stmt.local);
      return;
    case "forEach":
      fn(stmt.item);
      if (stmt.index !== null) fn(stmt.index);
      return;
    case "assign":
    case "eval":
    case "if":
    case "match":
    case "loop":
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

/** The rvalue of a `let`, `assign` or `eval`. */
export function rvalueOf(stmt: MirStmt): Rvalue | null {
  switch (stmt.kind) {
    case "let":
    case "assign":
    case "eval":
      return stmt.value;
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
      return null;
    default:
      return unreachable(stmt, "statement");
  }
}

/**
 * The functions a body names, in the order of their first mention: callees, `until`
 * predicates and function arguments of runtime operations. Functions reached through the
 * program tables (the `equals` of a cell, the body of a reaction) are not included.
 */
export function calledFns(fn: MirFn): ReadonlySet<FnId> {
  const called = new Set<FnId>();
  forEachRvalue(fn, (value) => {
    if (value.kind === "call") called.add(value.fn);
    else if (value.kind === "await") addPredicates(value.wait, called);
    else if (value.kind === "rt") {
      for (const arg of value.statics) if (arg.kind === "fn") called.add(arg.fn);
    }
  });
  return called;
}

/** The runtime operations of a body, in the order of their first use. */
export function usedRtOps(fn: MirFn): ReadonlySet<RtOp> {
  const used = new Set<RtOp>();
  forEachRvalue(fn, (value) => {
    if (value.kind === "rt") used.add(value.op);
  });
  return used;
}

/** Every rvalue of a body. */
export function forEachRvalue(fn: MirFn, visit: (value: Rvalue) => void): void {
  if (fn.body === null) return;
  forEachStmt(fn.body, (stmt) => {
    const value = rvalueOf(stmt);
    if (value !== null) visit(value);
  });
}

function addPredicates(wait: MirWait, into: Set<FnId>): void {
  switch (wait.kind) {
    case "until":
      into.add(wait.fn);
      return;
    case "all":
    case "any":
      for (const member of wait.members) addPredicates(member, into);
      return;
    case "frames":
    case "after":
    case "task":
    case "join":
    case "flush":
      return;
    default:
      return unreachable(wait, "wait");
  }
}

function visitNode(node: Rvalue | MirStmt, v: Visitor): void {
  switch (node.kind) {
    case "let":
      if (node.value !== null) visitNode(node.value, v);
      return;
    case "assign":
      visitNode(node.value, v);
      return visitPlace(node.place, "write", v);
    case "eval":
      return visitNode(node.value, v);
    case "if":
      return visitOperand(node.cond, v);
    case "match":
      return visitPlace(node.scrutinee, "read", v);
    case "forRange":
      visitOperand(node.from, v);
      return visitOperand(node.to, v);
    case "forEach":
      return visitPlace(node.source, "read", v);
    case "return":
      if (node.value !== null) visitOperand(node.value, v);
      return;
    case "loop":
    case "block":
    case "break":
    case "continue":
    case "trap":
      return;
    case "use":
    case "unary":
    case "cast":
    case "clone":
      return visitOperand(node.value, v);
    case "binary":
      visitOperand(node.left, v);
      return visitOperand(node.right, v);
    case "aggregate":
      for (const field of node.fields) visitOperand(field.value, v);
      return;
    case "array":
      for (const item of node.items) visitOperand(item, v);
      return;
    case "call":
    case "rt":
      for (const arg of node.args) visitOperand(arg, v);
      return;
    case "await":
      return visitWait(node.wait, v);
    case "ref":
      return visitPlace(node.place, node.mutable ? "borrowMut" : "borrow", v);
    default:
      return unreachable(node, "statement or rvalue");
  }
}

function visitWait(wait: MirWait, v: Visitor): void {
  switch (wait.kind) {
    case "frames":
      return visitOperand(wait.count, v);
    case "after":
      return visitOperand(wait.ms, v);
    case "until":
      for (const arg of wait.args) visitOperand(arg, v);
      return;
    case "task":
    case "join":
      return visitOperand(wait.task, v);
    case "all":
    case "any":
      for (const member of wait.members) visitWait(member, v);
      return;
    case "flush":
      return;
    default:
      return unreachable(wait, "wait");
  }
}

function visitOperand(operand: Operand, v: Visitor): void {
  if (operand.kind !== "const") visitPlace(operand.place, accessOf(operand), v);
  v.operand(operand);
}

function visitPlace(place: Place, access: PlaceAccess, v: Visitor): void {
  visitInsidePlace(place, v);
  v.place(place, access);
}

function visitInsidePlace({ base, proj }: Place, v: Visitor): void {
  if (base.kind === "cell") visitOperand(base.instance, v);
  for (const step of proj) {
    const operand = operandOfStep(step);
    if (operand !== null) visitOperand(operand, v);
  }
}

function operandOfStep(step: Projection): Operand | null {
  switch (step.kind) {
    case "index":
      return step.index;
    case "unit":
      return step.instance;
    case "field":
    case "tupleField":
    case "variant":
    case "some":
    case "inner":
    case "cell":
      return null;
    default:
      return unreachable(step, "projection");
  }
}

/** How an operand uses its place. */
export function accessOf(operand: Exclude<Operand, { readonly kind: "const" }>): PlaceAccess {
  switch (operand.kind) {
    case "read":
    case "copy":
      return "read";
    case "move":
      return "move";
    case "borrow":
      return "borrow";
    case "borrowMut":
      return "borrowMut";
    default:
      return unreachable(operand, "operand");
  }
}
