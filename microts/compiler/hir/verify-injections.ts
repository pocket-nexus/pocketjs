// The values a program provides under an injection key have one type, which is that of each
// injection of the key.

import type { DefId, TyId } from "../support/ids.ts";
import type { VueInjectExpr, VueInjectionKey, VueProvideExpr } from "./ops-vue.ts";
import type { VerifyContext } from "./verify-context.ts";

/**
 * Runs when every function has been seen: an injection may be in an earlier function than
 * the `provide` of its key. A type with a type parameter is known after instantiation.
 */
export function verifyInjections(cx: VerifyContext, uses: readonly (VueProvideExpr | VueInjectExpr)[]): void {
  const provided = new InjectedTypes();
  for (const use of uses) {
    if (use.kind !== "vue.provide" || !isKnown(cx, use.value.ty)) continue;
    const first = provided.of(use.key);
    if (first === undefined) provided.set(use.key, use.value.ty);
    else cx.expr(use, use.kind, use.value.ty === first, `every value under the key has the type ${cx.tyText(first)}`, use.value.ty);
  }
  for (const use of uses) {
    if (use.kind !== "vue.inject" || !isKnown(cx, use.ty)) continue;
    const given = provided.of(use.key);
    if (given !== undefined) cx.expr(use, use.kind, cx.q.isMaybe(use.ty, given), `the program provides a ${cx.tyText(given)} under the key`, use.ty);
  }
}

function isKnown(cx: VerifyContext, ty: TyId): boolean {
  return cx.isSound(ty) && cx.q.params(ty).size === 0;
}

class InjectedTypes {
  private readonly names = new Map<string, TyId>();
  private readonly symbols = new Map<DefId, TyId>();

  of(key: VueInjectionKey): TyId | undefined {
    return key.kind === "name" ? this.names.get(key.name) : this.symbols.get(key.def);
  }

  set(key: VueInjectionKey, ty: TyId): void {
    if (key.kind === "name") this.names.set(key.name, ty);
    else this.symbols.set(key.def, ty);
  }
}
