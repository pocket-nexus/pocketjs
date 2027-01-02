// Lowers TypeScript sources to MIR and runs them in the interpreter.
//
//   const lowered = compileCase(`export function f(n: i32): i32 { return n + 1; }`);
//   expect(lowered.call("f", "1")).toBe("2");
//   expectMir(lowered.text, `// CHECK: add(read n, 1)`);
//
// The stages are those of the compiler: frontend, monomorphisation, closure analysis, alias
// analysis, lowering. `lowerToMir` runs the MIR verifier, so every program here is a valid
// one. A test of a convention that no source construct reaches alone writes its functions
// against `lower/` with `compileWith`.

import { expect } from "bun:test";
import { analyzeAliases } from "../../../microts/compiler/analysis/alias.ts";
import { analyzeClosures } from "../../../microts/compiler/analysis/closures.ts";
import { type Monomorphic, monomorphise } from "../../../microts/compiler/analysis/instantiate.ts";
import { FnCx } from "../../../microts/compiler/lower/context.ts";
import { complete, type LowerInput, lowerToMir, prepare } from "../../../microts/compiler/lower/program.ts";
import type { ResultAbi } from "../../../microts/compiler/lower/result.ts";
import type { Shared } from "../../../microts/compiler/lower/shared.ts";
import type { ParamSpec } from "../../../microts/compiler/mir/builder.ts";
import type { MirFn, MirProgram, Place } from "../../../microts/compiler/mir/nodes.ts";
import { printProgram } from "../../../microts/compiler/mir/print.ts";
import type { DefId, FnId, LocalId } from "../../../microts/compiler/support/ids.ts";
import { renderDiagnostic } from "../../../microts/compiler/support/diag.ts";
import { fileCheck, formatFailures } from "../../../microts/compiler/testing/filecheck.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { accepted, lowerSource, type LowerSourceOptions } from "../frontend/lower/kit.ts";
import { RecordingHost, Run } from "../interp/run.ts";

/** Finds the ids of a source program by name. Fails when a name is not unique. */
export interface SourceNames {
  def(name: string): DefId;
  local(name: string): LocalId;
}

export interface LoweredCase {
  readonly program: MirProgram;
  readonly types: TypeInterner;
  /** The printed program. */
  readonly text: string;
  readonly host: RecordingHost;
  /** Calls a function the entry module exports. The module initialisers have run. Arguments and result are canonical text. */
  call(name: string, ...args: readonly string[]): string;
  /** The value of an exported variable. */
  state(name: string): string;
  /** The MIR functions whose name starts with the text. */
  fns(prefix: string): readonly MirFn[];
}

/** The input of the lowering for a source that has no error. */
export function analyse(files: string | Readonly<Record<string, string>>, options: LowerSourceOptions = {}): LowerInput {
  const lowered = lowerSource(files, options);
  const { session, types } = lowered;
  const mono = monomorphise(accepted(lowered), types, session.diagnostics);
  const check = (): void => {
    const errors = session.diagnostics.all().filter(({ severity }) => severity === "error");
    if (errors.length > 0) throw new Error(`the analyses reject the program:\n${errors.map((d) => renderDiagnostic(d, session.sources)).join("\n\n")}`);
  };
  check();
  const closures = analyzeClosures(mono.program, types, session.diagnostics);
  check();
  const alias = analyzeAliases(mono.program, types, closures, session.diagnostics);
  check();
  return { mono, types, closures, alias };
}

/** Lowers a source to verified MIR, runs the module initialisers and gives access to both. */
export function compileCase(files: string | Readonly<Record<string, string>>, options: LowerSourceOptions = {}): LoweredCase {
  const input = analyse(files, options);
  return start(lowerToMir(input), lowerToMir({ ...input, notes: true }), input.types);
}

/**
 * As `compileCase`, with functions a test writes against the conventions of `lower/`: for
 * a convention no source construct reaches yet, and for one that is easier to state alone.
 */
export function compileWith(source: string, options: LowerSourceOptions, write: (by: HandWritten) => void): LoweredCase {
  const input = analyse(source, options);
  const names = sourceNames(input.mono);
  const written = (notes: boolean): MirProgram => {
    const shared = prepare({ ...input, notes });
    write({
      shared,
      names,
      fn: (name, params, result, body) => {
        const spec = { name, role: "function" as const, params: params.map((param) => ({ binding: "value" as const, ...param })), ret: result.ty };
        const fn = shared.b.addFn(spec, (f, ...locals) => body(new FnCx(shared, f, result), ...locals.map((local) => f.local(local))));
        shared.b.addExport({ kind: "fn", name, fn });
        return fn;
      },
    });
    return complete(shared);
  };
  const noted = written(true);
  return start(written(false), noted, input.types);
}

export interface HandWritten {
  readonly shared: Shared;
  readonly names: SourceNames;
  /** Adds and exports a function. The body gets the places of the parameters. */
  fn(name: string, params: readonly ParamSpec[], result: ResultAbi, body: (cx: FnCx, ...params: Place[]) => void): FnId;
}

/** `noted`: the program lowered with notes, which is the one that runs, so that each read is compared with JavaScript. */
function start(program: MirProgram, noted: MirProgram, types: TypeInterner): LoweredCase {
  const run = new Run(noted, types, { host: new RecordingHost() });
  run.interp.init();
  return {
    program,
    types,
    text: printProgram(program, types),
    host: run.host,
    call(name, ...args) {
      const target = noted.exports.find((item) => item.kind === "fn" && item.name === name);
      if (target?.kind !== "fn") throw new Error(`the program exports no function "${name}"`);
      const fn = noted.fns.get(target.fn);
      const values = args.map((text, i) => {
        const param = fn.params[i];
        if (param === undefined) throw new Error(`"${name}" has no parameter ${i}`);
        return run.interp.parse(text, fn.locals.get(param).ty);
      });
      return run.interp.text(run.interp.callExport(name, values));
    },
    state: (name) => run.interp.text(run.interp.readExport(name)),
    fns: (prefix) => [...program.fns].filter((fn) => fn.name.startsWith(prefix)),
  };
}

/** Matches printed MIR with FileCheck directives. */
export function expectMir(text: string, checks: string): void {
  const failures = formatFailures(fileCheck(checks, text));
  if (failures !== "") throw new Error(`${failures}\n\nthe input was:\n${text}`);
  expect(failures).toBe("");
}

function sourceNames({ program }: Monomorphic): SourceNames {
  const one = <T>(what: string, name: string, found: readonly T[]): T => {
    const [first, second] = found;
    if (first === undefined || second !== undefined) throw new Error(`${first === undefined ? "no" : "more than one"} ${what} has the name ${name}`);
    return first;
  };
  return {
    def: (name) => one("definition", name, [...program.defs].filter((def) => def.name === name).map(({ id }) => id)),
    local: (name) => one("local", name, [...program.locals].filter((local) => local.name === name).map(({ id }) => id)),
  };
}
