/**
 * The lowering of a monomorphic program to MIR in the phase "built".
 *
 *   types.ts      the MIR type of every location; closure classes become sums
 *   module.ts     one unit per module, its cells, its initialiser
 *   instances.ts  one function per source function, static bindings and form, on demand
 *   closures.ts   creation and dispatch of closure values
 *   context.ts    the state of one function; binding.ts, targets.ts, result.ts and
 *                 invoke.ts hold the conventions its users share
 *   stmt.ts, expr.ts, place.ts, call.ts, coerce.ts, inline.ts, intrinsics.ts
 *                 the bodies
 *
 * The roots are the module initialisers and the exports of the entry module. Everything
 * else is made when a body refers to it, so the output has no function without a caller.
 * No operand has a mode and nothing is cloned here: the ownership pass decides both.
 */

import type { AliasFacts } from "../analysis/alias-facts.ts";
import type { ClosureFacts } from "../analysis/closure-facts.ts";
import { computeEffects } from "../analysis/effects.ts";
import { isHostCallable, isHostData } from "../analysis/host-exports.ts";
import { instanceName, type Monomorphic } from "../analysis/instantiate.ts";
import type { HirFnDef, HirProgram } from "../hir/nodes.ts";
import { MirBuilder } from "../mir/builder.ts";
import type { MirProgram } from "../mir/nodes.ts";
import { rtOpInfo } from "../mir/rtops.ts";
import { assertMirValid } from "../mir/verify.ts";
import { usedRtOps } from "../mir/visit.ts";
import { bug, unreachable } from "../support/assert.ts";
import type { Diagnostics } from "../support/diag.ts";
import type { DefId, FnId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import { type BoundFn, target } from "./binding.ts";
import { ClosureValues } from "./closures.ts";
import { FnCx } from "./context.ts";
import { Instances } from "./instances.ts";
import { callFn, passedTo } from "./invoke.ts";
import { ModuleState } from "./module.ts";
import { Notes } from "./notes.ts";
import type { FunctionWrites } from "./place-writes.ts";
import { settleMutability } from "./settle.ts";
import type { Shared } from "./shared.ts";
import { lowerBody, returned } from "./stmt.ts";
import { TypeLowering } from "./types.ts";
import { LoweringError, unsupported, within } from "./unsupported.ts";

export interface LowerInput {
  readonly mono: Monomorphic;
  readonly types: TypeInterner;
  readonly closures: ClosureFacts;
  readonly alias: AliasFacts;
  /**
   * Writes the notes that the identity check of the interpreter compares: see `NotedObject`
   * in mir/nodes.ts. For tests. Default: off.
   */
  readonly notes?: boolean;
}

/** The program in MIR, with the capabilities of every function, accepted by the verifier. */
export function lowerToMir(input: LowerInput): MirProgram {
  const run = () => complete(prepare(input));
  // What belongs to no definition is at the first one of the entry module.
  const { program } = input.mono;
  const { init, items } = program.modules.get(program.entry.module);
  const first = init ?? items[0];
  return first === undefined ? run() : within(program.defs.get(first).span, run);
}

/** As `lowerToMir`. Null for a program the lowering rejects, which is reported. */
export function tryLowerToMir(input: LowerInput, diagnostics: Diagnostics): MirProgram | null {
  try {
    return lowerToMir(input);
  } catch (error) {
    if (!(error instanceof LoweringError)) throw error;
    error.report(diagnostics);
    return null;
  }
}

/** Lowers every function the roots reach and closes the program. */
export function complete(shared: Shared): MirProgram {
  const { b, tys, state, instances, closureValues, types } = shared;
  const init = state.define((def) => instances.moduleInit(def));
  addExports(shared);
  do instances.drain();
  while (closureValues.drain());
  instances.assertComplete();
  tys.finish();
  addServices(b);
  const program = b.finish({ init });
  settleMutability(program);
  computeEffects(program);
  assertMirValid(program, types, "lower");
  return program;
}

/** The tables of a lowering before the first body: the types of every location, the units and the cells. */
export function prepare({ mono, types, closures, alias, notes = false }: LowerInput): Shared {
  const { program } = mono;
  const b = new MirBuilder(types, program.dialect);
  const tys = new TypeLowering(b, program, closures);
  const state = new ModuleState(b, program, closures, alias, tys);
  tys.collect(() => {
    state.declare();
    collectLocations(program, closures, tys);
  });
  const nameOf = (def: DefId) => displayName(mono, types, def);
  // `Instances` and `ClosureValues` refer to the tables they are part of.
  const sourceOf = (def: DefId) => mono.origins.get(def).def;
  const tables = { program, types, closures, alias, b, tys, state, notes: notes ? new Notes() : null, functionWrites: new Map<DefId, FunctionWrites>(), nameOf, sourceOf };
  const shared: Shared = {
    ...tables,
    get instances() {
      return instances;
    },
    get closureValues() {
      return closureValues;
    },
  };
  const instances = new Instances(shared, lowerBody);
  const closureValues = new ClosureValues(shared);
  return shared;
}

/** Lowers the types of parameters, locals and results, so that their names follow the order of the program. */
function collectLocations(program: HirProgram, closures: ClosureFacts, tys: TypeLowering): void {
  for (const id of program.locals.ids()) {
    const param = closures.staticParam(id);
    const hasValue = closures.staticLocal(id) === null && (param === null || param.dynamic);
    if (hasValue) tys.local(id);
  }
  for (const [id, def] of program.defs.entries()) if (def.kind === "fn") tys.result(id);
}

/**
 * What the host can reach: the functions and variables the entry module exports. An export
 * whose type contains a function is left out, because the host has no value of such a type;
 * a generic one is absent from the monomorphic program.
 */
function addExports(shared: Shared): void {
  const { program, closures, types, state, b } = shared;
  const { entry, modules } = program;
  switch (entry.kind) {
    case "app":
      return unsupported("an application with a view");
    case "headless":
      break;
    default:
      return unreachable(entry, "program entry");
  }
  for (const [name, id] of modules.get(entry.module).exports) {
    const bound = closures.staticGlobal(id);
    if (bound?.kind === "param") return bug(`the module-level binding "${name}" stands for a parameter`);
    const def = program.defs.get(bound === null ? id : bound.def);
    switch (def.kind) {
      case "fn": {
        if (!isHostCallable(program, types, def)) break;
        // A binding for a lambda of a module has no captures: no function is around it.
        const callee: BoundFn = def.role === "lambda" ? { kind: "lambda", def: def.id, captures: [] } : { kind: "function", def: def.id };
        b.addExport({ kind: "fn", name, fn: exportedFn(shared, def, callee) });
        break;
      }
      case "global":
        if (isHostData(types, def.ty)) b.addExport({ kind: "state", name, cell: state.cellOf(def.id), writable: def.mutable });
        break;
      case "externFn":
      case "externGlobal":
        return unsupported(`the export of the extern definition "${name}"`, def.span);
      case "typeParam":
        return bug("a type parameter is exported");
      default:
        return unreachable(def, "definition");
    }
  }
}

/**
 * The function of an export, which has the signature of the source: the host passes each
 * argument as a value. Where the code takes a place, a function of its own holds the
 * argument and passes the place of it, so what the code writes stays there.
 */
function exportedFn(shared: Shared, def: HirFnDef, callee: BoundFn): FnId {
  const { b, tys, instances, program } = shared;
  const instance = instances.request(callee, def.params.map(() => null), "value");
  if (instance.params.every(({ kind }) => kind === "value")) return instance.fn;
  const ret = tys.result(def.id);
  const fn = b.declareFn({
    name: `${shared.nameOf(def.id)}.export`,
    role: "function",
    params: def.params.map(({ local }) => ({ name: program.locals.get(local).name, ty: tys.local(local) })),
    ret,
    origin: { def: def.id, span: def.span },
  });
  const f = b.fnBuilder(fn);
  f.define(() => {
    const cx = new FnCx(shared, f, { kind: "value", ty: ret });
    const result = callFn(cx, instance.fn, passedTo(instance, def.params.map((_, i) => target(f.local(f.param(i))))));
    f.ret(returned(cx, result));
  });
  return fn;
}

/** Adds the capabilities of the services the bodies use. Each unit has its own already. */
function addServices(b: MirBuilder): void {
  const used = new Set([...b.fns].flatMap((fn) => [...usedRtOps(fn)].flatMap((op) => rtOpInfo(op).caps.map(({ cap }) => cap))));
  for (const cap of used) {
    switch (cap) {
      case "unit":
        break;
      case "host":
        b.addCap("host", { kind: "host" });
        break;
      case "ui":
      case "sched":
        return unsupported(`an operation of the service "${cap}"`);
      default:
        return unreachable(cap, "capability");
    }
  }
}

/**
 * The name of a definition with the functions around it. A function in the top-level
 * statements of a module has the name of the module initialiser left out.
 */
function displayName(mono: Monomorphic, types: TypeInterner, def: DefId): string {
  const full = instanceName(mono, types, def);
  let outer = mono.program.defs.get(def);
  while (outer.kind === "fn" && outer.parent !== null) outer = mono.program.defs.get(outer.parent);
  if (outer.kind !== "fn" || outer.role !== "module-init") return full;
  const { name } = mono.program.modules.get(outer.module);
  return outer.id === def ? `${name}.${full}` : full.slice(outer.name.length + 1);
}
