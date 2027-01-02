// The read-only half of visit.ts.

import { unreachable } from "../support/assert.ts";
import type { FnId, MirLocalId } from "../support/ids.ts";
import type { MatchBind, MirBlock, MirFn, MirStmt, MirWait, Operand, Place, Projection, RtStatic, Rvalue } from "./nodes.ts";
import type { RtOp } from "./rtops.ts";

/**
 * What a statement does at a place.
 * - "read": the operand modes `read` and `copy`, the scrutinee of a `match` that binds
 *   nothing, and the place of a `note`. Before the phase "owned" an operand carries no mode, so the argument
 *   for a `mut` parameter and the source of a `forEach` with a "mut" item are reads too:
 *   the callee and the item say that the place is written.
 * - "bind": "value" locals take parts of the place. Each part is copied or moved, as its
 *   type says.
 * - "move": the value leaves the place.
 * - "write": the value of the place is replaced and the old one is not used.
 * - "name": the place is a "ref" local that was declared without a value and names
 *   another place from here on. Nothing is stored.
 * - "readWrite": `take` and `replace`, which yield the old value and store another.
 * - "borrow", "borrowMut": a reference to the place, for the statement or for the life
 *   of the local that holds it. The target of a `sortBy` is a "borrowMut".
 */
export type PlaceAccess = "read" | "bind" | "move" | "write" | "name" | "readWrite" | "borrow" | "borrowMut";

/** The locals of a function; a `MirFn` qualifies. */
export type LocalTable = Pick<MirFn, "locals">;

interface Visitor {
  operand(operand: Operand): void;
  place(place: Place, access: PlaceAccess): void;
  /** The access to a place whose parts the binds receive. */
  bound(binds: readonly MatchBind[]): PlaceAccess;
}

const ignore = () => {};
const readOnly = (): PlaceAccess => "read";

/** Every operand of a statement or rvalue, nested ones included. */
export function forEachOperand(node: Rvalue | MirStmt, fn: (operand: Operand) => void): void {
  visitNode(node, { operand: fn, place: ignore, bound: readOnly });
}

/**
 * Every place of a statement or rvalue with the way it is used, nested ones included.
 * `fn` is the function the node is in: the bindings of its locals decide how a `match`
 * or an `unwrap` uses its place.
 */
export function forEachPlace(node: Rvalue | MirStmt, fn: LocalTable, visit: (place: Place, access: PlaceAccess) => void): void {
  visitNode(node, { operand: ignore, place: visit, bound: (binds) => accessOfBinds(binds, fn) });
}

/**
 * The strongest access the bindings of bound locals need: exclusive for a "mut" local,
 * else "bind" for a "value" local, else shared.
 */
export function accessOfBinds(binds: readonly MatchBind[], { locals }: LocalTable): PlaceAccess {
  if (binds.length === 0) return "read";
  const bindings = new Set(binds.map(({ local }) => locals.get(local).binding));
  if (bindings.has("mut")) return "borrowMut";
  return bindings.has("value") ? "bind" : "borrow";
}

/** The binds of a statement, those of every arm of a `match` in order. */
export function bindsOf(stmt: Extract<MirStmt, { readonly kind: "match" | "unwrap" }>): readonly MatchBind[] {
  return stmt.kind === "unwrap" ? stmt.binds : stmt.arms.flatMap((arm) => arm.binds);
}

/** The operands nested in a place. */
export function forEachOperandInPlace(place: Place, fn: (operand: Operand) => void): void {
  visitInsidePlace(place, { operand: fn, place: ignore, bound: readOnly });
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
    case "sortBy":
    case "block":
      fn(stmt.body);
      return;
    case "let":
    case "assign":
    case "eval":
    case "unwrap":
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

/**
 * The locals a statement declares: that of a `let`, the loop variables, and those an
 * `unwrap`, a `sortBy` or an arm of a `match` binds. The ones of `let` and `unwrap` are
 * in scope after the statement, all others in the block they are declared for.
 */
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
    case "sortBy":
      fn(stmt.a);
      fn(stmt.b);
      fn(stmt.result);
      return;
    case "match":
    case "unwrap":
      for (const { local } of bindsOf(stmt)) fn(local);
      return;
    case "assign":
    case "eval":
    case "if":
    case "loop":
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

/** The rvalue of a `let`, `assign` or `eval`. */
export function rvalueOf(stmt: MirStmt): Rvalue | null {
  switch (stmt.kind) {
    case "let":
    case "assign":
    case "eval":
      return stmt.value;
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
      return null;
    default:
      return unreachable(stmt, "statement");
  }
}

export interface LateBinding {
  readonly local: MirLocalId;
  /** What the local names from the statement on. */
  readonly place: Place;
}

/** The reference local the statement binds to a place, when its declaration is an earlier statement. */
export function lateBindingOf(stmt: MirStmt): LateBinding | null {
  if (stmt.kind !== "assign" || stmt.value.kind !== "ref") return null;
  const { base, proj } = stmt.place;
  return base.kind === "local" && proj.length === 0 ? { local: base.local, place: stmt.value.place } : null;
}

/**
 * The functions a body names, in the order of their first mention: callees, `until`
 * predicates and function arguments of runtime operations. Functions reached through the
 * program tables (the `equals` of a cell, the body of a reaction) are not included.
 */
export function calledFns(fn: MirFn): ReadonlySet<FnId> {
  const called = new Set<FnId>();
  forEachRvalue(fn, (value) => addCallees(value, called));
  return called;
}

function addCallees(value: Rvalue, into: Set<FnId>): void {
  switch (value.kind) {
    case "call":
      into.add(value.fn);
      return;
    case "await":
      return addPredicates(value.wait, into);
    case "rt":
      for (const arg of value.statics) addStaticFn(arg, into);
      return;
    case "use":
    case "unary":
    case "binary":
    case "cast":
    case "aggregate":
    case "array":
    case "ref":
    case "take":
    case "replace":
    case "clone":
      return;
    default:
      return unreachable(value, "rvalue");
  }
}

function addStaticFn(arg: RtStatic, into: Set<FnId>): void {
  switch (arg.kind) {
    case "fn":
      into.add(arg.fn);
      return;
    case "cell":
    case "reaction":
    case "unit":
    case "task":
    case "handler":
    case "static":
    case "name":
    case "int":
      return;
    default:
      return unreachable(arg, "static argument");
  }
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
    case "animation":
    case "request":
      return;
    default:
      return unreachable(wait, "wait");
  }
}

/**
 * In the order of evaluation: the operands inside a place come first, the access to a
 * place that is written comes last.
 */
function visitNode(node: Rvalue | MirStmt, v: Visitor): void {
  switch (node.kind) {
    case "let":
      if (node.value !== null) visitNode(node.value, v);
      return;
    case "assign":
      visitInsidePlace(node.place, v);
      visitNode(node.value, v);
      return v.place(node.place, accessOfTarget(node.value));
    case "eval":
      return visitNode(node.value, v);
    case "if":
      return visitOperand(node.cond, v);
    case "match":
      return visitPlace(node.scrutinee, v.bound(bindsOf(node)), v);
    case "unwrap":
      return visitPlace(node.place, v.bound(bindsOf(node)), v);
    case "forRange":
      visitOperand(node.from, v);
      return visitOperand(node.to, v);
    case "forEach":
      return visitOperand(node.source, v);
    case "sortBy":
      return visitPlace(node.target, "borrowMut", v);
    case "return":
      if (node.value !== null) visitOperand(node.value, v);
      return;
    case "note":
      return visitPlace(node.place, "read", v);
    case "trap":
      if (node.message !== null) visitOperand(node.message, v);
      return;
    case "loop":
    case "block":
    case "break":
    case "continue":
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
    case "take":
      return visitPlace(node.place, "readWrite", v);
    case "replace":
      visitInsidePlace(node.place, v);
      visitOperand(node.value, v);
      return v.place(node.place, "readWrite");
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
    case "animation":
      return visitOperand(wait.animation, v);
    case "request":
      return visitOperand(wait.request, v);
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
    case "variantField":
    case "some":
    case "inner":
    case "cell":
      return null;
    default:
      return unreachable(step, "projection");
  }
}

/** What an assignment of the value does at its place. */
export function accessOfTarget(value: Rvalue): PlaceAccess {
  return value.kind === "ref" ? "name" : "write";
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
