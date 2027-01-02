// The state of the application: one struct per unit with a field per cell, and `App`,
// which owns the host and every capability. `App::new` runs the module initialisers, and
// each exported function is a method that lends the capabilities the function uses.

import { bug } from "../../support/assert.ts";
import type { CapDef, HostExport, MirFn, UnitDef } from "../../mir/nodes.ts";
import type { AssocItem, Expr, FnParam, Item } from "./ast.ts";
import { block, bound, call, field, generics, init, letMut, letStmt, param, path, ref, refMut, stmt, structLit, ty as rust } from "./build.ts";
import { data, doc, fieldDef, fn, fnParam, impl, self, struct } from "./build-item.ts";
import { anyValue } from "./emit-const.ts";
import type { EmitContext } from "./emit-context.ts";
import { laterCap, result } from "./emit-fn.ts";
import { boundType, returnType, valueType } from "./emit-types.ts";
import { NameScope, snakeCase } from "./names.ts";
import { RUNTIME } from "./runtime-abi.ts";

const PUB = { vis: "pub" } as const;
const APP = path("app");
const SELF = path("self");

/** The storage structs of the units. */
export function storageItems(cx: EmitContext): readonly Item[] {
  return Array.from(cx.program.units, (unit) => {
    checkSingleton(unit);
    const fields = unit.cells.map((cell) => fieldDef(cx.names.cell(cell), valueType(cx, cx.program.cells.get(cell).ty)));
    return struct(cx.names.storage(unit.id), data.named(fields), { attrs: [doc(`The state of the ${unit.kind} \`${unit.name}\`.`)] });
  });
}

function checkSingleton({ name, storage }: UnitDef): void {
  if (storage.kind !== "singleton") bug(`the unit "${name}" has the storage "${storage.kind}", which the Rust emitter does not have yet`, { pass: "emit-rust" });
}

/** Where the capabilities are: fields of `app` in `App::new`, of `self` in a method. */
type Owner = typeof APP | typeof SELF;

export function appItems(cx: EmitContext): readonly Item[] {
  const { program, names } = cx;
  const { entry } = program;
  for (const slot of ["runReaction", "runHandler", "resumeTask"] as const) {
    if (entry[slot] !== null) bug(`the entry "${slot}" has no form in the Rust emitter yet`, { pass: "emit-rust" });
  }
  const states = Array.from(program.caps).filter(({ kind }) => kind.kind !== "host");
  const fields = states.map((cap) => fieldDef(names.cap(cap.id), rust.path(names.storage(unitOf(cap)))));
  const hostParam = param.type("H", [bound.trait(RUNTIME.host)]);
  const app = struct("App", data.named([fieldDef("host", rust.path("H"), PUB), ...fields]), {
    ...PUB,
    attrs: [doc("The application and the host it runs on.")],
    generics: generics([hostParam]),
  });

  const slots = states.map((cap) => init(names.cap(cap.id), initialStorage(cx, program.units.get(unitOf(cap)))));
  const initialise = program.fns.get(entry.init);
  const writes = initialise.caps.some(({ mode }) => mode === "exclusive");
  const construct: AssocItem = fn(
    "new",
    [fnParam("host", rust.path("H"))],
    block([(writes ? letMut : letStmt)("app", structLit("Self", [init("host"), ...slots])), stmt(callFrom(cx, initialise, APP, []))], APP),
    { ...PUB, ret: rust.self, attrs: [doc("Runs the module initialisers.")] },
  );
  const methods = program.exports.flatMap((item) => (item.kind === "fn" ? [method(cx, names.method(item), program.fns.get(item.fn))] : []));
  const unmount = entry.unmount === null ? [] : [method(cx, "unmount", program.fns.get(entry.unmount))];
  return [app, impl(rust.path("App", rust.path("H")), [construct, ...methods, ...unmount], { generics: generics([hostParam]) })];
}

function unitOf({ name, kind }: CapDef) {
  return kind.kind === "unit" ? kind.unit : laterCap(name, kind.kind);
}

/** The storage before the initialisers ran. They write every cell before a function reads it. */
function initialStorage(cx: EmitContext, { id, name, cells }: UnitDef): Expr {
  return structLit(cx.names.storage(id), cells.map((cell) => {
    const { name: cellName, ty } = cx.program.cells.get(cell);
    const value = anyValue(cx, ty) ?? bug(`the cell "${name}.${cellName}" has a type without values`, { pass: "emit-rust" });
    return init(cx.names.cell(cell), value);
  }));
}

/** Calls a function with the capabilities it uses, borrowed from the application. */
function callFrom(cx: EmitContext, fn: MirFn, owner: Owner, args: readonly Expr[]): Expr {
  const caps = fn.caps.map(({ cap, mode }) => {
    const place = field(owner, cx.names.cap(cap));
    return mode === "exclusive" ? refMut(place) : ref(place);
  });
  return call(cx.names.fn(fn.id), ...caps, ...args);
}

/** A method of `App` that runs a function. A reference it returns points into the application or into the argument. */
function method(cx: EmitContext, name: string, target: MirFn): AssocItem {
  if (target.body === null) return bug(`the exported function "${target.name}" has no body`, { pass: "emit-rust" });
  const { retRef } = target;
  const lifetime = retRef?.kind === "param" ? "a" : null;
  // A parameter with the name of the function would hide it from the call.
  const scope = new NameScope([cx.names.fn(target.id)]);
  const params = target.params.map((local): FnParam & { readonly name: string } => {
    const { name: source, ty, binding } = target.locals.get(local);
    const rustName = scope.unique(snakeCase(source));
    return { ...fnParam(rustName, boundType(cx, ty, binding, retRef?.kind === "param" && retRef.local === local ? lifetime : null)), name: rustName };
  });
  const value = callFrom(cx, target, SELF, params.map((each) => path(each.name)));
  const type = returnType(cx, target, lifetime);
  return fn(name, params.map(({ pat, ty }) => ({ pat, ty })), type === null ? block([stmt(value)]) : block([], value), {
    ...PUB,
    self: self.refMut,
    generics: generics(lifetime === null ? [] : [param.lifetime(lifetime)]),
    ...result(type),
  });
}

/** The expression for the content of an exported variable, where `app` is the application. */
export function statePath(cx: EmitContext, app: string, item: Extract<HostExport, { readonly kind: "state" }>): Expr {
  const { unit } = cx.program.cells.get(item.cell);
  return field(path(app), cx.names.cap(cx.program.units.get(unit).cap), cx.names.cell(item.cell));
}
