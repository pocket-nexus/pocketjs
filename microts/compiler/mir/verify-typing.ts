// Types of places, operands and statements.

import { unreachable } from "../support/assert.ts";
import type { MirLocalId, TyId } from "../support/ids.ts";
import { isInteger } from "../types/ty.ts";
import type { MirBlock, MirFn, MirStmt } from "./nodes.ts";
import { operandType, type PlaceEnv, typePlace } from "./place.ts";
import { constProblem } from "./verify-const.ts";
import { checkMatch, checkUnwrap } from "./verify-match.ts";
import type { MirRule, VerifyContext } from "./verify-report.ts";
import { RvalueTyping } from "./verify-rvalue.ts";
import { checkSort } from "./verify-sort.ts";
import { forEachOperand, forEachPlace, forEachStmt } from "./walk.ts";

/** Each place against its projections. The other rules rely on `Place.ty`. */
export function checkPlaces(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  const env: PlaceEnv = { interner: cx.types, tables: cx.program, locals: fn.locals };
  forEachStmt(body, (stmt) =>
    forEachPlace(stmt, fn, ({ base, proj, ty }) => {
      const result = typePlace(env, base, proj);
      if (!result.ok) cx.report("place-type", result.message, fn, stmt);
      else if (result.ty !== ty) cx.report("place-type", `a place of the type ${cx.show(result.ty)} carries the type ${cx.show(ty)}`, fn, stmt);
    }),
  );
}

export function checkStatements(cx: VerifyContext, fn: MirFn, body: MirBlock): void {
  forEachStmt(body, (stmt) => {
    forEachOperand(stmt, (operand) => {
      if (operand.kind !== "const") return;
      const problem = constProblem(cx, operand.value, operand.ty);
      if (problem !== null) cx.report("const-type", problem, fn, stmt);
    });
    checkStatement(cx, fn, stmt);
  });
}

function checkStatement(cx: VerifyContext, fn: MirFn, stmt: MirStmt): void {
  const { types } = cx;
  const bad = (rule: MirRule, message: string) => cx.report(rule, message, fn, stmt);
  const typeOfLocal = (local: MirLocalId) => fn.locals.get(local).ty;
  const rvalues = new RvalueTyping(cx, fn, stmt);
  const store = (found: TyId | null, target: TyId) => {
    if (found !== null && found !== target) bad("value-type", `a value of the type ${cx.show(found)} is stored as ${cx.show(target)}`);
  };
  switch (stmt.kind) {
    case "let":
      if (stmt.value !== null) store(rvalues.typeOf(stmt.value), typeOfLocal(stmt.local));
      return;
    case "assign":
      return store(rvalues.typeOf(stmt.value), stmt.place.ty);
    case "eval":
      rvalues.typeOf(stmt.value);
      return;
    case "if": {
      const cond = operandType(stmt.cond);
      if (cond !== types.bool) bad("condition-type", `a condition has the type ${cx.show(cond)}`);
      return;
    }
    case "match":
      return checkMatch(cx, fn, stmt);
    case "unwrap":
      if (stmt.trap === "throw") bad("trap-message", "an unwrap has no message for a throw");
      return checkUnwrap(cx, fn, stmt);
    case "sortBy":
      return checkSort(cx, fn, stmt);
    case "forRange": {
      const variable = typeOfLocal(stmt.local);
      const fits = isInteger(types.get(variable)) && operandType(stmt.from) === variable && operandType(stmt.to) === variable;
      if (!fits) bad("loop-type", "the variable and both bounds of a range are not of one integer type");
      return;
    }
    case "forEach": {
      const source = operandType(stmt.source);
      const elem = types.elementType(source);
      if (elem === undefined) bad("loop-type", `a loop over ${cx.show(source)}, which has no elements`);
      else if (typeOfLocal(stmt.item) !== elem) bad("loop-type", `the item has the type ${cx.show(typeOfLocal(stmt.item))}, the elements ${cx.show(elem)}`);
      if (stmt.index !== null && !isInteger(types.get(typeOfLocal(stmt.index)))) bad("loop-type", "the index of a loop is an integer");
      return;
    }
    case "return": {
      const found = stmt.value === null ? types.unit : operandType(stmt.value);
      if (found !== fn.ret) bad("return-type", `${cx.show(found)} is returned from a function that returns ${cx.show(fn.ret)}`);
      return;
    }
    case "trap": {
      const { reason, message } = stmt;
      if ((reason === "throw") !== (message !== null)) bad("trap-message", `a trap with the reason "${reason}" has ${message === null ? "no" : "a"} message`);
      const found = message === null ? types.str : operandType(message);
      if (found !== types.str) bad("trap-message", `the message of a trap has the type ${cx.show(found)}`);
      return;
    }
    case "loop":
    case "block":
    case "break":
    case "continue":
    case "note":
      return;
    default:
      return unreachable(stmt, "statement");
  }
}
