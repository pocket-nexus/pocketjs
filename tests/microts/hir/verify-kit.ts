// Programs for the verifier tests: most are one function around the node under test.

import { verifyHir, type HirRule, type HirVerifyOptions } from "../../../microts/compiler/hir/verify.ts";
import type { Dialect, HirDef, HirExpr, HirFnDef, HirLocal, HirModule, HirProgram } from "../../../microts/compiler/hir/nodes.ts";
import type { DefId, IndexVec, LocalId, ModuleId } from "../../../microts/compiler/support/ids.ts";
import { type FnKit, type FnSpec, Kit, type ModuleKit, type Sample } from "./kit.ts";

/** One rule: a program that keeps it and one that breaks it and nothing else. */
export interface RuleCase {
  readonly rule: HirRule;
  /** What the broken program does. */
  readonly when: string;
  readonly valid: () => Sample;
  readonly broken: () => Sample;
  readonly options?: HirVerifyOptions;
}

/** The distinct rules a program breaks, sorted. */
export function brokenRules({ program, types }: Sample, options: HirVerifyOptions = {}): string[] {
  return [...new Set(verifyHir(program, types, options).map((issue) => issue.rule))].sort();
}

/** A module with one async function of the given body. An expression it returns becomes its last statement. */
export function inFn(build: (f: FnKit, k: Kit, m: ModuleKit) => HirExpr | void, spec: FnSpec = { async: true }, dialect: Dialect = "solid"): Sample {
  const k = new Kit(dialect);
  const m = k.module("m");
  m.fn("subject", spec, (f) => {
    const expr = build(f, k, m);
    if (expr !== undefined) f.do(expr);
  });
  m.finish();
  return k.sample("case", { kind: "headless", module: m.id });
}

/** A case whose two programs differ in one expression statement. */
export function exprCase(rule: HirRule, when: string, valid: (k: Kit, f: FnKit) => HirExpr, broken: (k: Kit, f: FnKit) => HirExpr, dialect: Dialect = "solid"): RuleCase {
  return { rule, when, valid: () => inFn((f, k) => valid(k, f), undefined, dialect), broken: () => inFn((f, k) => broken(k, f), undefined, dialect) };
}

/** A case whose two programs are the body of one function. */
export function bodyCase(rule: HirRule, when: string, valid: (f: FnKit, k: Kit) => void, broken: (f: FnKit, k: Kit) => void, spec?: FnSpec): RuleCase {
  return { rule, when, valid: () => inFn((f, k) => valid(f, k), spec), broken: () => inFn((f, k) => broken(f, k), spec) };
}

/** The sample with other tables. */
export function patch(sample: Sample, change: (program: HirProgram, sample: Sample) => Partial<HirProgram>): Sample {
  return { ...sample, program: { ...sample.program, ...change(sample.program, sample) } };
}

export function patchFn(sample: Sample, name: string, change: (fn: HirFnDef, sample: Sample) => Partial<HirFnDef>): Sample {
  return patch(sample, ({ defs }) => ({ defs: defs.map((def) => (def.kind === "fn" && def.name === name ? { ...def, ...change(def, sample) } : def)) }));
}

export function patchModule(sample: Sample, name: string, change: (module: HirModule) => Partial<HirModule>): Sample {
  return patch(sample, ({ modules }) => ({ modules: modules.map((m) => (m.name === name ? { ...m, ...change(m) } : m)) }));
}

export function patchLocal(sample: Sample, name: string, change: (local: HirLocal) => Partial<HirLocal>): Sample {
  return patch(sample, ({ locals }) => ({ locals: locals.map((l) => (l.name === name ? { ...l, ...change(l) } : l)) }));
}

export function defNamed(program: HirProgram, name: string): HirDef {
  return found([...program.defs].find((def) => def.name === name), name);
}

export function localNamed(program: HirProgram, name: string): HirLocal {
  return found([...program.locals].find((local) => local.name === name), name);
}

export function moduleNamed(program: HirProgram, name: string): HirModule {
  return found([...program.modules].find((module) => module.name === name), name);
}

/** The id after the last one of a table. */
export function outside<I extends DefId | LocalId | ModuleId, T>(table: IndexVec<I, T>, brand: (n: number) => I): I {
  return brand(table.length);
}

function found<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`the program has no ${name}`);
  return value;
}
