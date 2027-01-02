// The modes of operands, the places values move out of, and the references functions
// return. Each statement is checked by itself.

import { unreachable } from "../support/assert.ts";
import type { MirFn, MirStmt, Operand, Rvalue } from "./nodes.ts";
import { noteLeft } from "./notes.ts";
import type { OwnedContext } from "./verify-owned-report.ts";
import { type OwnedNames, passedOperands } from "./verify-owned-names.ts";
import { bindsOf, forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

/** What a position asks of its operand. */
type Wanted = "value" | "shared" | "exclusive";

export function checkModes(cx: OwnedContext, names: OwnedNames): void {
  const { fn, body } = names;
  forEachStmt(body, (stmt) => {
    for (const [operand, wanted] of operandsOf(cx, fn, stmt)) {
      const problem = modeProblem(cx, operand, wanted);
      if (problem !== null) cx.report("owned-mode", problem, fn, stmt);
    }
    forEachPlace(stmt, fn, ({ base, proj }, access) => {
      if (proj.some(({ kind }) => kind === "some" || kind === "variant" || kind === "variantField")) cx.report("owned-downcast", "a place reaches a payload that no pattern has bound", fn, stmt);
      // One arm can take a part while another one writes: the access is then the stronger one.
      const binds = (access === "bind" || access === "borrowMut") && (stmt.kind === "match" || stmt.kind === "unwrap") ? bindsOf(stmt) : [];
      const takes = binds.some(({ local }) => fn.locals.get(local).binding === "value" && !cx.isCopy(fn.locals.get(local).ty));
      if (access !== "move" && !takes) return;
      const owns = base.kind === "local" && fn.locals.get(base.local).binding === "value";
      if (!owns) cx.report("owned-move-source", "a value moves out of storage that has to keep it", fn, stmt);
      else if (proj.some(({ kind }) => kind === "index")) cx.report("owned-move-source", "a value moves out of an element", fn, stmt);
    });
    if (stmt.kind === "return" && fn.retRef !== null && stmt.value !== null) checkReturned(cx, names, stmt, stmt.value);
  });
}

function modeProblem(cx: OwnedContext, operand: Operand, wanted: Wanted): string | null {
  if (operand.kind === "const") return wanted === "exclusive" ? "a constant is lent for writing" : null;
  const isCopy = cx.isCopy(operand.place.ty);
  switch (wanted) {
    case "value": {
      const mode = isCopy ? "copy" : "move";
      return operand.kind === mode ? null : `a use that takes the value has the mode ${operand.kind}, not ${mode}`;
    }
    // A bitwise copy can be lent as well as its place.
    case "shared":
      return operand.kind === "borrow" || (operand.kind === "copy" && isCopy) ? null : `a use that reads has the mode ${operand.kind}`;
    case "exclusive":
      return operand.kind === "borrowMut" ? null : `a use that writes has the mode ${operand.kind}`;
    default:
      return unreachable(wanted, "use");
  }
}

/** The operands a statement has outside places. */
function operandsOf(cx: OwnedContext, fn: MirFn, stmt: MirStmt): readonly (readonly [Operand, Wanted])[] {
  const value = rvalueOf(stmt);
  if (value !== null) return operandsOfValue(cx, value);
  switch (stmt.kind) {
    case "if":
      return [[stmt.cond, "value"]];
    case "forRange":
      return [[stmt.from, "value"], [stmt.to, "value"]];
    case "forEach": {
      const { binding, ty } = fn.locals.get(stmt.item);
      return [[stmt.source, binding === "mut" ? "exclusive" : binding === "ref" || cx.isCopy(ty) ? "shared" : "value"]];
    }
    case "return":
      return stmt.value === null ? [] : [[stmt.value, fn.retRef === null ? "value" : "shared"]];
    case "trap":
      return stmt.message === null ? [] : [[stmt.message, "shared"]];
    case "let":
    case "assign":
    case "eval":
    case "match":
    case "unwrap":
    case "loop":
    case "sortBy":
    case "block":
    case "break":
    case "continue":
      return [];
    case "note":
      return noteLeft();
    default:
      return unreachable(stmt, "statement");
  }
}

function operandsOfValue({ program }: OwnedContext, value: Rvalue): readonly (readonly [Operand, Wanted])[] {
  switch (value.kind) {
    case "use":
    case "unary":
    case "cast":
    case "replace":
      return [[value.value, "value"]];
    case "binary":
      return [[value.left, "value"], [value.right, "value"]];
    case "aggregate":
      return value.fields.map((field) => [field.value, "value"]);
    case "array":
      return value.items.map((item) => [item, "value"]);
    case "clone":
      return [[value.value, "shared"]];
    case "call":
    case "rt":
      return (passedOperands(program, value) ?? []).map(({ operand, mode }) => [operand, mode === "value" ? "value" : mode === "ref" ? "shared" : "exclusive"]);
    case "ref":
    case "take":
    case "await":
      return [];
    default:
      return unreachable(value, "rvalue");
  }
}

function checkReturned(cx: OwnedContext, names: OwnedNames, stmt: MirStmt, value: Operand): void {
  const { fn } = names;
  const { retRef } = fn;
  if (retRef === null) return;
  const bad = (message: string) => cx.report("owned-returned-reference", message, fn, stmt);
  if (value.kind !== "borrow") return bad("the function returns no reference to a place");
  const { base } = names.storage(value.place);
  const fits = retRef.kind === "cap" ? base.kind === "cap" && base.cap === retRef.cap : base.kind === "local" && base.local === retRef.local;
  if (!fits) return bad("the reference is not below the place the function names");
  if (names.names(value.place).some((local) => names.isExclusive(local))) bad("the reference is made from an exclusive one, which ends with the function");
}
