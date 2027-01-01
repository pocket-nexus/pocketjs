// Programs for the tests of the closure analysis, on top of the HIR test kit. A program is
// one headless module; names of definitions and locals are unique within a program.

import type { ClassTree, ClosureFacts, LambdaCapture } from "../../../microts/compiler/analysis/closure-facts.ts";
import { analyzeClosures } from "../../../microts/compiler/analysis/closures.ts";
import type { IntrinsicId } from "../../../microts/compiler/hir/intrinsics.ts";
import type { HirAssignOp, HirExpr, HirProgram, HirStmt } from "../../../microts/compiler/hir/nodes.ts";
import { assertHirValid } from "../../../microts/compiler/hir/verify.ts";
import { type Diagnostic, Diagnostics } from "../../../microts/compiler/support/diag.ts";
import { type ClosureId, type DefId, type FileId, idOf, type LocalId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { Span } from "../../../microts/compiler/support/span.ts";
import type { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { type Body, type FnKit, type FnSpec, Kit, type ModuleKit, type Sample, SPAN } from "../hir/kit.ts";

export interface Analysis {
  readonly program: HirProgram;
  readonly types: TypeInterner;
  readonly facts: ClosureFacts;
  readonly diagnostics: readonly Diagnostic[];
  def(name: string): DefId;
  local(name: string): LocalId;
  /** The kind and the captures of a lambda, as text: `escaping [count: own assigned]`. */
  lambda(name: string): string;
  /** The names of the members of a class. */
  members(id: ClosureId | null): readonly string[];
  /** The callee of a call, as text. */
  callee(call: HirExpr): string;
  names(defs: readonly DefId[]): readonly string[];
}

export function analyse(sample: Sample): Analysis {
  const { program, types } = sample;
  assertHirValid(program, types);
  const diags = new Diagnostics();
  const facts = analyzeClosures(program, types, diags);
  const find = <I, T extends { readonly name: string; readonly id: I }>(table: Iterable<T>, name: string): I => {
    const [found, ...others] = [...table].filter((entry) => entry.name === name);
    if (found === undefined || others.length > 0) throw new Error(`the program has ${others.length + (found === undefined ? 0 : 1)} entries called ${name}`);
    return found.id;
  };
  const nameOf = (def: DefId): string => program.defs.get(def).name;
  const capture = ({ local, assigned, storage }: LambdaCapture): string => `${program.locals.get(local).name}: ${storage}${assigned ? " assigned" : ""}`;
  const def = (name: string): DefId => find(program.defs, name);
  const members = (id: ClosureId | null): readonly string[] => (id === null ? [] : facts.classes.get(id).members.map((member) => nameOf(member.def)));
  return {
    program,
    types,
    facts,
    diagnostics: diags.all(),
    def,
    local: (name) => find(program.locals, name),
    lambda: (name) => {
      const { kind, captures } = facts.lambda(def(name));
      return `${kind} [${captures.map(capture).join(", ")}]`;
    },
    members,
    callee: (call) => {
      const callee = facts.callee(call.id);
      switch (callee.kind) {
        case "direct":
          return `direct ${nameOf(callee.def)}`;
        case "param":
          return `param ${program.locals.get(callee.param).name}`;
        case "class":
          return `class {${members(callee.class).join(", ")}}`;
      }
    },
    names: (defs) => defs.map(nameOf),
  };
}

/** Analyses one module. What `build` returns is the handle to the nodes the test asks about. */
export function analyseModule<T>(build: (m: ClosureModule) => T): readonly [Analysis, T] {
  const k = new Kit("solid");
  const m = new ClosureModule(k);
  const handle = build(m);
  m.module.finish(m.init);
  return [analyse(k.sample("closures", { kind: "headless", module: m.module.id })), handle];
}

/** A position in the source; positions order the program text. */
export function at(line: number): Span {
  return Span.of(idOf<FileId>(0), line, line + 1);
}

/** The forms the tests of this analysis use, in the notation of `Kit`. */
export class ClosureModule {
  readonly module: ModuleKit;
  init: Body = () => {};
  /** `() => i32`, the type of most closures of the tests. */
  readonly reader: TyId;
  /** `(value: i32) => i32`. */
  readonly step: TyId;

  constructor(readonly k: Kit) {
    this.module = k.module("m");
    this.reader = k.t.fn([], k.t.i32);
    this.step = k.t.fn([k.t.i32], k.t.i32);
  }

  fn(name: string, spec: FnSpec, body: Body): DefId {
    return this.module.fn(name, spec, body);
  }

  /** A function with a span, as the expression that creates it. */
  lambdaAt(f: FnKit, line: number, name: string, spec: FnSpec, body: Body): HirExpr {
    const { params = [], ret = this.k.t.unit } = spec;
    const signature = { typeParams: [], params: params.map(([, ty]) => ty), ret };
    const def = this.k.b.declareFn({ name, module: this.module.id, span: at(line), role: "lambda", parent: f.id, async: spec.async ?? false, exported: false, signature });
    this.k.define(def, this.module.id, params, null, body);
    return this.k.b.lambda(def, at(line));
  }

  /** `(value) => value + 1`. */
  increment(f: FnKit, name: string): HirExpr {
    const { k } = this;
    return f.arrow(name, [["value", k.t.i32]], k.t.i32, (_, value) => k.bin("add", k.local(value), k.i32(1)));
  }

  /** `() => local`. */
  read(f: FnKit, name: string, local: LocalId): HirExpr {
    return f.arrow(name, [], this.k.t.i32, () => this.k.local(local));
  }

  assign(line: number, local: LocalId, value: HirExpr, op: HirAssignOp = "set"): HirExpr {
    return this.k.b.assign(this.k.local(local), op, value, at(line));
  }

  intrinsic(op: IntrinsicId, ty: TyId, ...args: HirExpr[]): HirExpr {
    return this.k.b.expr("intrinsic", { op, typeArgs: [], args }, ty, SPAN);
  }

  push(array: LocalId, value: HirExpr): HirExpr {
    return this.intrinsic("arr.push", this.k.t.i32, this.k.local(array), value);
  }

  /** `xs.forEach(callback)` over an array of integers. */
  forEach(array: LocalId, callback: HirExpr): HirExpr {
    return this.intrinsic("arr.forEach", this.k.t.unit, this.k.local(array), callback);
  }

  /** `const name: (() => i32)[] = []`. */
  readers(f: FnKit, name = "readers"): LocalId {
    return f.const(name, this.k.array(this.reader));
  }

  less(local: LocalId, limit: number): HirExpr {
    return this.k.bin("lt", this.k.local(local), this.k.i32(limit));
  }

  if(f: FnKit, cond: HirExpr, then: () => void, otherwise?: () => void): HirStmt {
    return this.k.b.stmt("if", { cond, then: f.block(then), else: otherwise === undefined ? null : f.block(otherwise) }, SPAN);
  }

  while(f: FnKit, cond: HirExpr, body: () => void): HirStmt {
    return this.k.b.stmt("while", { cond, body: f.block(body) }, SPAN);
  }

  /** `for (let name = 0; name < 3; name++) body`. */
  for(f: FnKit, name: string, body: (variable: LocalId) => void): HirStmt {
    const { k } = this;
    const variable = f.local(name, k.t.i32, "loop", true);
    const init = [k.b.let(variable, k.i32(0), SPAN)];
    return k.b.stmt("for", { init, cond: this.less(variable, 3), step: this.assign(90, variable, k.i32(1), "add"), body: f.block(() => body(variable)) }, SPAN);
  }

  /** `for (const name of items) body`. */
  forOf(f: FnKit, name: string, items: HirExpr, elem: TyId, body: (item: LocalId) => void): HirStmt {
    const binder = f.local(name, elem, "binder");
    return this.k.b.stmt("forOf", { binder, iterable: items, body: f.block(() => body(binder)) }, SPAN);
  }
}

/** The classes inside a type: a class as the text `of` gives it, an option or array as `[…]`, a tuple as `(…)`. */
export function treeText(tree: ClassTree, of: (id: ClosureId) => string): string {
  switch (tree.kind) {
    case "none":
      return "-";
    case "fn":
      return of(tree.class);
    case "inner":
      return `[${treeText(tree.inner, of)}]`;
    case "tuple":
      return `(${tree.elems.map((elem) => treeText(elem, of)).join(", ")})`;
  }
}
