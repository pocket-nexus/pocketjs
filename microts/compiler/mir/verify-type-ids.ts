// Type ids: every `TyId` a program stores was issued by its interner, and so was the id
// of every nominal definition. The interner throws on any other id, so nothing that
// looks a type up runs before this check.

import { CompilerBug } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { MirFn, MirStmt } from "./nodes.ts";
import type { VerifyContext } from "./verify-report.ts";
import { typesIn } from "./verify-types.ts";
import { forEachOperand, forEachPlace, forEachStmt, rvalueOf } from "./walk.ts";

/** Expects every other reference of the program to lead to an entry. */
export function checkTypeIds(cx: VerifyContext): void {
  const { program, types } = cx;
  const known = new Map<TyId, boolean>();
  const need = (ty: TyId, where: string, fn: MirFn | null = null, stmt: MirStmt | null = null) => {
    let issued = known.get(ty);
    if (issued === undefined) {
      issued = exists(() => types.get(ty));
      known.set(ty, issued);
    }
    if (!issued) cx.report("dangling-id", `${where} has the type ${ty}, which does not exist`, fn, stmt);
  };
  const define = (what: string, name: string, lookup: () => unknown) => {
    if (!exists(lookup)) cx.report("dangling-id", `the ${what} "${name}" lays out a definition that does not exist`);
  };
  const { structs, enums, unions, newtypes, sums } = program.types;
  for (const { shape, name, fields } of structs.values()) {
    define("struct", name, () => types.isShapeDefined(shape));
    for (const field of fields) need(field.ty, `the field "${name}.${field.name}"`);
  }
  for (const { def, name } of enums.values()) define("enum", name, () => types.enumDef(def));
  for (const { def, name } of unions.values()) define("union", name, () => types.unionDef(def));
  for (const { def, name } of newtypes.values()) define("newtype", name, () => types.newtype(def));
  for (const { name, variants } of sums) for (const v of variants) for (const f of v.fields) need(f.ty, `the field "${name}::${v.name}.${f.name}"`);
  for (const { name, ty } of program.cells) need(ty, `the cell "${name}"`);
  for (const { name, ty } of program.statics) need(ty, `the static "${name}"`);
  for (const { name, result } of program.tasks) need(result, `the result of the task "${name}"`);
  for (const fn of program.fns) {
    need(fn.ret, "the result", fn);
    for (const [id, { ty }] of fn.locals.entries()) need(ty, `the local _${id}`, fn);
    if (fn.body === null) continue;
    forEachStmt(fn.body, (stmt) => {
      forEachPlace(stmt, fn, ({ ty }) => need(ty, "a place", fn, stmt));
      forEachOperand(stmt, (operand) => {
        if (operand.kind === "const") need(operand.ty, "a constant", fn, stmt);
      });
      const value = rvalueOf(stmt);
      for (const ty of value === null ? [] : typesIn(value)) need(ty, "a value", fn, stmt);
    });
  }
}

/** Whether a lookup in the interner finds an entry. The interner has no query for it. */
function exists(lookup: () => unknown): boolean {
  try {
    lookup();
    return true;
  } catch (e) {
    if (e instanceof CompilerBug) return false;
    throw e;
  }
}
