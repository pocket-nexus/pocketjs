// The unit of a headless conformance case: the module of its program and the expressions
// the native runner places behind it.

import { bug } from "../../support/assert.ts";
import type { TyId } from "../../support/ids.ts";
import type { HostExport, MirProgram } from "../../mir/nodes.ts";
import type { NativeCaseUnit } from "../../testing/native-project.ts";
import type { TypeInterner } from "../../types/interner.ts";
import type { Expr } from "./ast.ts";
import { method, path, ref } from "./build.ts";
import { canonical } from "./emit-canon.ts";
import type { EmitContext } from "./emit-context.ts";
import { type EmittedModule, emitModule } from "./emit.ts";
import { statePath } from "./emit-state.ts";
import { printExpr } from "./print.ts";

/** The parts of a `HeadlessCase` the emitter needs. */
export interface CaseShape {
  readonly name: string;
  /** Names of exported functions without parameters, in call order. */
  readonly functions: readonly string[];
  /** Names of exported variables that are read after each call. */
  readonly probes: readonly string[];
  /** The absolute path of the case directory, which embedded files are relative to. */
  readonly directory?: string;
}

/** Writes the module of a program. `canon`: the types whose values the harness prints. */
export type EmitWith = (canon: readonly TyId[]) => EmittedModule;

/**
 * `program` is in the phase "owned" and exports every function and probe of the case. `emit`:
 * what writes the module in place of `emitModule`, such as the stage of the driver with its session.
 */
export function emitCaseUnit(program: MirProgram, types: TypeInterner, { name, functions, probes, directory }: CaseShape, emit?: EmitWith): NativeCaseUnit {
  const calls = functions.map((fn) => exported(program, name, "fn", fn));
  const reads = probes.map((probe) => exported(program, name, "state", probe));
  const results = calls.map((item) => program.fns.get(item.fn));
  for (const { name: fn, params } of results) if (params.length > 0) bug(`the case function "${fn}" of "${name}" has parameters`, { pass: "emit-rust" });
  const canon = [...results.map(({ ret }) => ret), ...reads.map(({ cell }) => program.cells.get(cell).ty)];
  const { text, files, context } = emit?.(canon) ?? emitModule(program, types, { canon, ...(directory === undefined ? {} : { assetRoot: directory }) });
  return {
    name,
    rustModule: text,
    files,
    // The harness lends its host; `App` owns one, and a copy reports to the same place.
    setup: "App::new(*host)",
    entries: calls.map((item, i) => {
      const fn = results[i];
      const value = method(path("state"), context.names.method(item));
      const call = canonText(context, fn?.ret, value, (fn?.retRef ?? null) === null ? ref(value) : value);
      // A value of the type `!` implements no trait.
      const returns = fn === undefined || types.get(fn.ret).kind !== "never";
      return { fn: item.name, call: returns ? call : `{ let value: core::convert::Infallible = ${call}; value }` };
    }),
    probes: reads.map((item) => ({ name: item.name, read: stateText(context, item) })),
  };
}

function stateText(cx: EmitContext, item: Extract<HostExport, { readonly kind: "state" }>): string {
  const value = statePath(cx, "state", item);
  return canonText(cx, cx.program.cells.get(item.cell).ty, value, ref(value));
}

/** An expression that implements `Canon`: the value, or a writer that borrows it. `lent` is a reference to what has the type. */
function canonText(cx: EmitContext, ty: TyId | undefined, value: Expr, lent: Expr): string {
  const shown = ty === undefined ? lent : canonical(cx, ty, lent);
  return printExpr(shown === lent ? value : shown);
}

function exported<K extends HostExport["kind"]>(program: MirProgram, owner: string, kind: K, name: string): Extract<HostExport, { readonly kind: K }> {
  const isNamed = (item: HostExport): item is Extract<HostExport, { readonly kind: K }> => item.kind === kind && item.name === name;
  return program.exports.find(isNamed) ?? bug(`the program of the case "${owner}" does not export ${kind === "fn" ? "the function" : "the variable"} "${name}"`, { pass: "emit-rust" });
}
