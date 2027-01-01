// The unit of a headless conformance case: the module of its program and the expressions
// the native runner places behind it.

import { bug } from "../../support/assert.ts";
import type { HostExport, MirProgram } from "../../mir/nodes.ts";
import type { NativeCaseUnit } from "../../testing/native-project.ts";
import type { TypeInterner } from "../../types/interner.ts";
import { emitModule } from "./emit.ts";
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

/** `program` is in the phase "owned" and exports every function and probe of the case. */
export function emitCaseUnit(program: MirProgram, types: TypeInterner, { name, functions, probes, directory }: CaseShape): NativeCaseUnit {
  const calls = functions.map((fn) => exported(program, name, "fn", fn));
  const reads = probes.map((probe) => exported(program, name, "state", probe));
  const results = calls.map((item) => program.fns.get(item.fn));
  for (const { name: fn, params } of results) if (params.length > 0) bug(`the case function "${fn}" of "${name}" has parameters`, { pass: "emit-rust" });
  const canon = [...results.map(({ ret }) => ret), ...reads.map(({ cell }) => program.cells.get(cell).ty)];
  const { text, context } = emitModule(program, types, { canon, ...(directory === undefined ? {} : { assetRoot: directory }) });
  return {
    name,
    rustModule: text,
    // The harness lends its host; `App` owns one, and a copy reports to the same place.
    setup: "App::new(*host)",
    entries: calls.map((item, i) => {
      const call = `state.${context.names.method(item)}()`;
      const fn = results[i];
      // A value of the type `!` implements no trait.
      const returns = fn === undefined || types.get(fn.ret).kind !== "never";
      return { fn: item.name, call: returns ? call : `{ let value: core::convert::Infallible = ${call}; value }` };
    }),
    probes: reads.map((item) => ({ name: item.name, read: printExpr(statePath(context, "state", item)) })),
  };
}

function exported<K extends HostExport["kind"]>(program: MirProgram, owner: string, kind: K, name: string): Extract<HostExport, { readonly kind: K }> {
  const isNamed = (item: HostExport): item is Extract<HostExport, { readonly kind: K }> => item.kind === kind && item.name === name;
  return program.exports.find(isNamed) ?? bug(`the program of the case "${owner}" does not export ${kind === "fn" ? "the function" : "the variable"} "${name}"`, { pass: "emit-rust" });
}
