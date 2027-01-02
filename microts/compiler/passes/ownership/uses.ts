/**
 * What a position does with its operand. Before the phase "owned" the operand itself does
 * not say: the parameter of the callee, the table of runtime operations and the type do.
 */

import { bug, unreachable } from "../../support/assert.ts";
import type { MirFn, MirStmt, Operand, Rvalue } from "../../mir/nodes.ts";
import { noteLeft } from "../../mir/notes.ts";
import { operandType } from "../../mir/place.ts";
import { rtParamMode } from "../../mir/rtops.ts";
import { rvalueOf } from "../../mir/visit.ts";
import type { OwnershipContext } from "./context.ts";

export type Role =
  /** The position takes a value of its own, which is a bitwise copy. */
  | "copy"
  /** The position takes a value of its own. */
  | "consume"
  | "inspect"
  /** The position writes the place. */
  | "mut";

export interface Use {
  readonly operand: Operand;
  readonly role: Role;
  /** The position among the operands of the statement, in the order of evaluation. */
  readonly index: number;
}

type MapUse = (use: Use) => Operand;

/** The operands of a statement itself. An operand inside a place is not one: it is always a copy. */
export function usesOf(cx: OwnershipContext, fn: MirFn, stmt: MirStmt): readonly Use[] {
  const found: Use[] = [];
  const collect = (use: Use) => {
    found.push(use);
    return use.operand;
  };
  const value = rvalueOf(stmt);
  if (value === null) mapControl(cx, fn, stmt, collect, () => {});
  else mapRvalue(cx, value, collect);
  return found;
}

/** Replaces the operands `usesOf` lists. */
export function mapUses(cx: OwnershipContext, fn: MirFn, stmt: MirStmt, map: MapUse): void {
  switch (stmt.kind) {
    case "let":
      if (stmt.value !== null) stmt.value = mapRvalue(cx, stmt.value, map);
      return;
    case "assign":
    case "eval":
      stmt.value = mapRvalue(cx, stmt.value, map);
      return;
    default:
      // Every other statement holds its operands itself. `mapControl` lists them all.
      return mapControl(cx, fn, stmt, map, (store) => store());
  }
}

/** `write` runs the function that stores a mapped operand, or leaves the statement as it is. */
function mapControl(cx: OwnershipContext, fn: MirFn, stmt: MirStmt, map: MapUse, write: (store: () => void) => void): void {
  const own = (operand: Operand, index = 0) => map({ operand, role: owned(cx, operand), index });
  switch (stmt.kind) {
    case "if": {
      const cond = own(stmt.cond);
      return write(() => void (stmt.cond = cond));
    }
    case "forRange": {
      const from = own(stmt.from);
      const to = own(stmt.to, 1);
      return write(() => {
        stmt.from = from;
        stmt.to = to;
      });
    }
    case "forEach": {
      const source = map({ operand: stmt.source, role: sourceRole(cx, fn, stmt), index: 0 });
      return write(() => void (stmt.source = source));
    }
    case "return": {
      if (stmt.value === null) return;
      const value = own(stmt.value);
      return write(() => void (stmt.value = value));
    }
    case "trap": {
      if (stmt.message === null) return;
      const message = map({ operand: stmt.message, role: "inspect", index: 0 });
      return write(() => void (stmt.message = message));
    }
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
      return;
    case "note":
      return noteLeft();
    default:
      return unreachable(stmt, "statement");
  }
}

/** A loop copies elements out of an array it borrows; elements that are no bitwise copy come from an array it owns. */
function sourceRole(cx: OwnershipContext, fn: MirFn, { item }: Extract<MirStmt, { readonly kind: "forEach" }>): Role {
  const { binding, ty } = fn.locals.get(item);
  switch (binding) {
    case "mut":
      return "mut";
    case "ref":
      return "inspect";
    case "value":
      return cx.copyable(ty) ? "inspect" : "consume";
    default:
      return unreachable(binding, "binding");
  }
}

function owned(cx: OwnershipContext, operand: Operand): Role {
  return cx.copyable(operandType(operand)) ? "copy" : "consume";
}

function mapRvalue(cx: OwnershipContext, value: Rvalue, map: MapUse): Rvalue {
  let index = 0;
  const use = (operand: Operand, role: Role) => map({ operand, role, index: index++ });
  const own = (operand: Operand) => use(operand, owned(cx, operand));
  switch (value.kind) {
    case "use":
    case "unary":
    case "cast":
      return { ...value, value: own(value.value) };
    case "binary": {
      const left = own(value.left);
      return { ...value, left, right: own(value.right) };
    }
    case "aggregate":
      return { ...value, fields: value.fields.map(({ name, value }) => ({ name, value: own(value) })) };
    case "array":
      return { ...value, items: value.items.map(own) };
    case "call": {
      const { params, locals } = cx.program.fns.get(value.fn);
      const args = value.args.map((arg, i) => {
        const param = params[i] ?? bug("a call has more arguments than the callee has parameters");
        const { binding } = locals.get(param);
        return binding === "value" ? own(arg) : use(arg, binding === "mut" ? "mut" : "inspect");
      });
      return { ...value, args };
    }
    case "rt": {
      const args = value.args.map((arg, i) => {
        const mode = rtParamMode(value.op, i);
        switch (mode) {
          case "copy":
          case "own":
            return own(arg);
          case "ref":
            return use(arg, "inspect");
          case "mut":
            return use(arg, "mut");
          case null:
            return bug(`"${value.op}" takes no operand ${i}`);
          default:
            return unreachable(mode, "operand mode");
        }
      });
      return { ...value, args };
    }
    case "replace":
      return { ...value, value: own(value.value) };
    case "clone":
      return { ...value, value: use(value.value, "inspect") };
    case "ref":
    case "take":
      return value;
    case "await":
      return bug("an await, which the task lowering replaces");
    default:
      return unreachable(value, "rvalue");
  }
}
