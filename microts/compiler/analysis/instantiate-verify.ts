// What monomorphisation adds to the invariants of `verifyHir`.

import { CompilerBug } from "../support/assert.ts";
import type { DefId, TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { printTy } from "../types/print.ts";
import type { HirDef, HirExpr, HirProgram } from "../hir/nodes.ts";
import { walkFn } from "../hir/visit.ts";

/**
 * Each place where a program is still generic: a type parameter, a type that contains one,
 * or a list of type arguments. Empty for the output of `monomorphise`.
 */
export function genericRemains(program: HirProgram, types: TypeInterner): string[] {
  const found: string[] = [];
  const concrete = (ty: TyId, where: string): void => {
    if (types.containsParam(ty)) found.push(`${where} has the type ${printTy(types, ty)}`);
  };
  const noArgs = (typeArgs: readonly TyId[], where: string): void => {
    if (typeArgs.length > 0) found.push(`${where} has ${typeArgs.length} type arguments`);
  };

  for (const local of program.locals) concrete(local.ty, `local ${local.name}#${local.id}`);
  for (const def of program.defs) {
    const where = `${def.name}@${def.id}`;
    for (const ty of signatureTypes(def, types)) concrete(ty, where);
    if (def.kind === "typeParam") found.push(`${where} is a type parameter`);
    if (def.kind !== "fn") continue;
    if (def.typeParams.length > 0) found.push(`${where} has type parameters`);
    walkFn(def, {
      enterExpr: (expr) => {
        const at = `${expr.kind} ${expr.id} in ${where}`;
        concrete(expr.ty, at);
        noArgs(typeArgsOf(expr), at);
      },
    });
  }
  return found;
}

export function assertMonomorphic(program: HirProgram, types: TypeInterner): void {
  const found = genericRemains(program, types);
  if (found.length > 0) throw new CompilerBug(`the program is still generic: ${found[0]}`, { pass: "analysis/instantiate", detail: found.join("\n") });
}

/** The types a definition records outside its locals and its body. */
function signatureTypes(def: HirDef, types: TypeInterner): readonly TyId[] {
  if (def.kind === "global" || def.kind === "externGlobal") return [def.ty];
  if (def.kind === "externFn") return [...def.params.map((param) => param.ty), def.ret];
  if (def.kind === "typeParam") return [];
  const { props = [], emits = [], models = [], slots = [] } = def.vue ?? {};
  const shapes = slots.flatMap((slot) => (slot.props === null ? [] : [types.object(slot.props)]));
  return [def.ret, ...[...props, ...models].map((decl) => decl.ty), ...emits.flatMap((emit) => emit.params), ...shapes];
}

function typeArgsOf(expr: HirExpr): readonly TyId[] {
  return "typeArgs" in expr ? expr.typeArgs : [];
}
