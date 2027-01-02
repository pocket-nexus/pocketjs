// References from an expression to a local or a definition.

import { unreachable } from "../support/assert.ts";
import type { TyId } from "../support/ids.ts";
import type { HirDef, HirExpr, HirFnRefExpr, HirGlobalExpr, HirLambdaExpr, HirLocalExpr } from "./nodes.ts";
import type { FnScope, VerifyContext } from "./verify-context.ts";
import { sameTypes } from "./verify-types.ts";

export function verifyReference(cx: VerifyContext, scope: FnScope, expr: HirLocalExpr | HirGlobalExpr | HirFnRefExpr | HirLambdaExpr): void {
  switch (expr.kind) {
    case "local": {
      const local = cx.localAt(expr.local);
      if (local === null) return cx.expr(expr, "dangling-id", false, `local ${expr.local} exists`);
      cx.expr(expr, "local-owner", scope.enclosing.has(local.owner), `${local.name} belongs to ${scope.fn.name} or to a function around it`);
      return hasDeclaredType(cx, expr, local.ty);
    }
    case "global": {
      const def = cx.defAt(expr.def);
      if (def === null) return cx.expr(expr, "dangling-id", false, `definition ${expr.def} exists`);
      if (def.kind !== "global" && def.kind !== "externGlobal") return cx.expr(expr, "global-def", false, `${def.name} is a module-level binding, not a "${def.kind}"`);
      verifyImported(cx, scope, expr, def);
      return hasDeclaredType(cx, expr, def.ty);
    }
    case "fnRef": {
      const def = cx.defAt(expr.def);
      if (def === null) return cx.expr(expr, "dangling-id", false, `definition ${expr.def} exists`);
      verifyImported(cx, scope, expr, def);
      const callable = def.kind === "externFn" || (def.kind === "fn" && (def.role === "function" || def.role === "method" || def.role === "constructor"));
      if (!callable) return cx.expr(expr, "fn-ref-def", false, `${def.name} is a function, method, constructor or extern function`);
      return hasSignature(cx, scope, expr);
    }
    case "lambda": {
      const def = cx.defAt(expr.def);
      if (def === null) return cx.expr(expr, "dangling-id", false, `definition ${expr.def} exists`);
      // The body of a nested function may refer to the function itself and to its siblings.
      const visible = def.kind === "fn" && (def.role === "lambda" || def.role === "thunk") && def.parent !== null && scope.enclosing.has(def.parent);
      if (!visible) return cx.expr(expr, "lambda-def", false, `${def.name} is a lambda or thunk of ${scope.fn.name} or of a function around it`);
      return hasSignature(cx, scope, expr);
    }
    default:
      return unreachable(expr, "reference");
  }
}

/**
 * A module runs after those it imports, so what it names is in one of them. An export can
 * be that of a module further down. An extern module has nothing to run, and a global
 * declaration is visible without an import.
 */
export function verifyImported(cx: VerifyContext, { fn }: FnScope, expr: HirExpr, def: HirDef): void {
  if (def.kind === "typeParam" || cx.program.modules.get(def.module).kind === "extern") return;
  cx.expr(expr, "module-imports", cx.reaches(fn.module, def.module), `${def.name} is a definition of a module that ${fn.name} can import it from`);
}

function hasDeclaredType(cx: VerifyContext, expr: HirExpr, declared: TyId): void {
  if (cx.isSound(declared)) cx.expr(expr, "reference-type", expr.ty === declared, `the type is the declared one, ${cx.tyText(declared)}`, expr.ty);
}

function hasSignature(cx: VerifyContext, scope: FnScope, expr: HirFnRefExpr | HirLambdaExpr): void {
  const def = cx.defAt(expr.def);
  if (def === null) return;
  const count = def.kind === "fn" ? def.typeParams.length : 0;
  if (count !== expr.typeArgs.length) return cx.expr(expr, "type-args", false, `${def.name} takes ${count} type arguments, not ${expr.typeArgs.length}`);
  for (const arg of expr.typeArgs) if (!cx.usable(arg, scope.enclosing, { kind: "expr", expr }, expr.span)) return;

  const signature = cx.signature(def, expr.typeArgs);
  if (signature === null) return;
  const fn = cx.q.as(expr.ty, "fn");
  const same = fn !== null && sameTypes(fn.params, signature.params) && fn.ret === signature.ret && fn.async === signature.async;
  cx.expr(expr, "reference-type", same, `the type is the signature of ${def.name}`, expr.ty);
}
