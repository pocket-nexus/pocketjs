// Generic HIR programs for the tests of monomorphisation, on top of the HIR test kit.

import { expect } from "bun:test";
import { instanceName, type Monomorphic, monomorphise } from "../../../microts/compiler/analysis/instantiate.ts";
import { genericRemains } from "../../../microts/compiler/analysis/instantiate-verify.ts";
import type { HirDef, HirFnRole } from "../../../microts/compiler/hir/nodes.ts";
import { printDef, printProgram } from "../../../microts/compiler/hir/print.ts";
import { verifyHir } from "../../../microts/compiler/hir/verify.ts";
import { type Diagnostic, Diagnostics } from "../../../microts/compiler/support/diag.ts";
import type { DefId, LocalId, ModuleId, TyId } from "../../../microts/compiler/support/ids.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import { FnKit, Kit, type ModuleKit, type ParamSpec, type Sample, SPAN } from "../hir/kit.ts";

/** A span that no other node has, to tell which node a diagnostic names. */
export function at(offset: number): Span {
  return Span.of(SPAN.file, offset, offset + 1);
}

export interface GenericSpec {
  /** Type parameter names. */
  readonly of: readonly string[];
  /** The constraint of the first type parameter. */
  readonly extends?: TyId;
  readonly role?: HirFnRole;
  readonly exported?: boolean;
  readonly sig: (...types: TyId[]) => { readonly params?: readonly ParamSpec[]; readonly ret: TyId };
}

/** Takes the type parameters, then the function and its parameters. */
export type GenericBody = (...types: TyId[]) => (f: FnKit, ...params: LocalId[]) => void;

/** A generic function of a module, or of `parent` when one is given. */
export function generic(k: Kit, module: ModuleId, parent: DefId | null, name: string, spec: GenericSpec, body: GenericBody): DefId {
  const { role = parent === null ? "function" : "lambda", exported = false } = spec;
  const id = k.b.declareFn({ name, module, span: SPAN, role, parent, async: false, exported });
  const typeParams = spec.of.map((param, i) => k.b.typeParam({ name: param, span: SPAN, owner: id, constraint: i === 0 ? (spec.extends ?? null) : null }));
  const types = typeParams.map((param) => k.t.param(param));
  const { params = [], ret } = spec.sig(...types);
  k.b.setSignature(id, { typeParams, params: params.map(([, ty]) => ty), ret });
  k.define(id, module, params, null, body(...types));
  return id;
}

/** A headless program of one module. `build` declares its functions. */
export function program(build: (k: Kit, m: ModuleKit) => void): Sample {
  const k = new Kit("solid");
  const m = k.module("main");
  build(k, m);
  m.finish();
  return k.sample("case", { kind: "headless", module: m.id });
}

export class Result {
  constructor(
    readonly sample: Sample,
    readonly mono: Monomorphic,
    readonly diagnostics: readonly Diagnostic[],
  ) {}

  get defs(): HirDef[] {
    return [...this.mono.program.defs];
  }

  /** The names of the functions except the module initialisers, in the order of their ids. */
  get names(): string[] {
    return this.defs.flatMap((def) => (def.kind === "fn" && def.role !== "module-init" ? [this.name(def.id)] : []));
  }

  get codes(): string[] {
    return this.diagnostics.map((d) => d.code);
  }

  name(id: DefId): string {
    return instanceName(this.mono, this.sample.types, id);
  }

  /** The printed definition with that instance name. */
  print(name: string): string {
    const def = this.defs.find((d) => this.name(d.id) === name);
    if (def === undefined) throw new Error(`no definition ${name} among ${this.defs.map((d) => this.name(d.id)).join(", ")}`);
    return printDef(this.mono.program, this.sample.types, def.id);
  }

  text(): string {
    return printProgram(this.mono.program, this.sample.types, { types: "all" });
  }
}

export function run(sample: Sample): Result {
  const diagnostics = new Diagnostics();
  const mono = monomorphise(sample.program, sample.types, diagnostics);
  return new Result(sample, mono, diagnostics.all());
}

export function issues({ program, types }: Sample): string[] {
  return verifyHir(program, types).map(({ rule, message }) => `[${rule}] ${message}`);
}

/** Checks the input, the result and that nothing was reported. */
export function runValid(sample: Sample): Result {
  expect(issues(sample)).toEqual([]);
  const result = run(sample);
  expect(result.diagnostics).toEqual([]);
  checkResult(result);
  return result;
}

/** The invariants of a result without errors. */
export function checkResult({ sample, mono, defs }: Result): void {
  expect(issues({ ...sample, program: mono.program })).toEqual([]);
  expect(genericRemains(mono.program, sample.types)).toEqual([]);
  expect(mono.origins.length).toBe(defs.length);
}

/** The program reports these codes and the result is valid apart from its `error` nodes. */
export function runRejected(sample: Sample, ...codes: string[]): Result {
  expect(issues(sample)).toEqual([]);
  const result = run(sample);
  expect(result.codes).toEqual(codes);
  const rest = verifyHir(result.mono.program, sample.types, { allowErrors: true });
  expect(rest.map(({ rule, message }) => `[${rule}] ${message}`)).toEqual([]);
  return result;
}
