// Functions: one Rust function per MIR function. Its parameters are the capabilities it
// uses, in the order of `MirFn.caps`, and then its own, each by its binding.

import { bug } from "../../support/assert.ts";
import type { CapId } from "../../support/ids.ts";
import type { CapMode, MirFn } from "../../mir/nodes.ts";
import type { FnItem, FnParam, Generics, Type } from "./ast.ts";
import { block, bound, call, generics, letMut, pat, param, path, stmt, ty as rust } from "./build.ts";
import { fn as fnItem, fnParam } from "./build-item.ts";
import { Body } from "./emit-body.ts";
import type { EmitContext } from "./emit-context.ts";
import { FnScope } from "./emit-scope.ts";
import { boundType, returnType } from "./emit-types.ts";
import { RUNTIME } from "./runtime-abi.ts";

/** The lifetime of the value a returned reference points into. */
const RETURNED = "a";

/** Null for a function another crate implements. */
export function fnDef(cx: EmitContext, fn: MirFn): FnItem | null {
  const { body, retRef } = fn;
  if (body === null) return null;
  const scope = new FnScope(cx, fn);
  if (fn.async) return scope.fail("an async function, which the task lowering replaces");
  const caps = fn.caps.map(({ cap, mode }) => fnParam(cx.names.cap(cap), capType(cx, cap, mode, retRef?.kind === "cap" && retRef.cap === cap ? RETURNED : null)));
  // Names are given to the parameters first. Which of them are `mut` is known when the body is complete.
  for (const local of fn.params) scope.local(local);
  const shaped = cx.body(() => new Body(scope).fnBody(body));
  // The reference a caller lends outlives the function, and a variable of that type takes no
  // reference to a local. A variable of the function does.
  const rebound = fn.params.filter((local) => scope.info(local).binding === "ref" && scope.facts.mutable.has(scope.local(local))).map((local) => scope.local(local));
  const first = [...(cx.recursive.has(fn.id) ? [stmt(call(RUNTIME.checkStack))] : []), ...rebound.map((name) => letMut(name, path(name)))];
  const written = first.length === 0 ? shaped : block([...first, ...shaped.stmts], shaped.tail);
  const params = fn.params.map((local): FnParam => {
    const { ty, binding } = scope.info(local);
    const name = scope.local(local);
    const lifetime = retRef?.kind === "param" && retRef.local === local ? RETURNED : null;
    return fnParam(scope.facts.mutable.has(name) && binding !== "ref" ? pat.bindMut(name) : name, boundType(cx, ty, binding, lifetime));
  });
  const lent: Generics = generics(retRef === null ? [] : [param.lifetime(RETURNED)]);
  return fnItem(cx.names.fn(fn.id), [...caps, ...params], written, { generics: lent, ...result(returnType(cx, fn, RETURNED)) });
}

/** The reference of a capability: the storage of a unit, or the host. */
function capType(cx: EmitContext, cap: CapId, mode: CapMode, lifetime: string | null): Type {
  const { kind, name } = cx.program.caps.get(cap);
  const referent =
    kind.kind === "host" ? rust.impl(bound.trait(RUNTIME.host))
    : kind.kind === "unit" ? rust.path(cx.names.storage(kind.unit))
    : laterCap(name, kind.kind);
  return mode === "exclusive" ? rust.refMut(referent, lifetime) : rust.ref(referent, lifetime);
}

/** The part of the application state is the work of a later wave. */
export function laterCap(name: string, kind: string): never {
  return bug(`the capability "${name}" of the kind "${kind}" has no form in the Rust emitter yet`, { pass: "emit-rust" });
}

export function result(type: Type | null): { readonly ret?: Type } {
  return type === null ? {} : { ret: type };
}
