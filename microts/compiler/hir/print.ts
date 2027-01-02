// The text form of HIR: pseudo-TypeScript that depends only on the program's tables.
//
// - `name#3` is local 3 and `name@3` is definition 3; `?#3` names an id that is not in
//   its table, so that a broken program can be printed.
// - A lambda or thunk is printed where it is created as `lambda(name@3)`. Its body is a
//   function of its module like any other, with `in parent@2` after its header.
// - Functions show the type they declare: for an async function the awaited type.
// - A flag or an option of an operation is printed only when it is set. A value that is
//   evaluated again after its first use has the prefix `bind`, or `get` for a Solid prop.
// - The type of an expression is printed on request. The shape of an object literal and
//   the enum of an enum literal repeat that type: they are printed where they contradict it.
// - A function has component macros exactly when its role is `sfc-setup`. A program that
//   breaks this rule has `with macros` or `without macros` in the header of the function.
// - The origin and the owner of a local follow from where it is bound, and the items of a
//   module and the owner of a type parameter from the definitions: each is printed where
//   it contradicts that, in parentheses after the name or as a line of its own.

import { unreachable } from "../support/assert.ts";
import type { DefId, ModuleId } from "../support/ids.ts";
import { Writer } from "../support/writer.ts";
import type { TypeInterner } from "../types/interner.ts";
import type {
  HirDef,
  HirEntry,
  HirExpr,
  HirExternFnDef,
  HirFnDef,
  HirModule,
  HirProgram,
  HirStmt,
  HirTypeParamDef,
} from "./nodes.ts";
import type { VueSfcInfo } from "./ops-vue.ts";
import { BodyPrinter, type HirPrintOptions } from "./print-body.ts";
import { propertyKey, quote } from "./print-text.ts";

export type { HirPrintOptions } from "./print-body.ts";

export function printProgram(program: HirProgram, types: TypeInterner, options: HirPrintOptions = {}): string {
  return print(program, types, options, (p) => p.program());
}

export function printModule(program: HirProgram, types: TypeInterner, module: ModuleId, options: HirPrintOptions = {}): string {
  return print(program, types, options, (p) => p.module(program.modules.get(module)));
}

/** One definition. A function is printed with its body, without the lambdas it creates. */
export function printDef(program: HirProgram, types: TypeInterner, def: DefId, options: HirPrintOptions = {}): string {
  return print(program, types, options, (p) => p.def(program.defs.get(def)));
}

export function printStmt(program: HirProgram, types: TypeInterner, stmt: HirStmt, options: HirPrintOptions = {}): string {
  return print(program, types, options, (p) => p.body.stmt(stmt));
}

export function printExpr(program: HirProgram, types: TypeInterner, expr: HirExpr, options: HirPrintOptions = {}): string {
  return print(program, types, options, (p) => p.body.expr(expr));
}

function print(program: HirProgram, types: TypeInterner, options: HirPrintOptions, body: (p: ProgramPrinter) => void): string {
  const printer = new ProgramPrinter(program, types, options);
  body(printer);
  return printer.w.toString();
}

class ProgramPrinter {
  readonly w = new Writer("  ");
  readonly body: BodyPrinter;

  constructor(
    private readonly hir: HirProgram,
    types: TypeInterner,
    options: HirPrintOptions,
  ) {
    this.body = new BodyPrinter(hir, types, this.w, options);
  }

  program(): void {
    this.w.line(`${this.hir.dialect} program, ${this.entry(this.hir.entry)}`);
    for (const module of this.hir.modules) {
      this.w.line();
      this.module(module);
      this.w.line();
    }
    for (const def of this.hir.defs) {
      if (def.kind !== "typeParam" || this.isListed(def)) continue;
      this.w.line();
      this.def(def);
      this.w.line();
    }
  }

  /** Whether the header of the owner has the type parameter. */
  private isListed({ id, owner }: HirTypeParamDef): boolean {
    const { defs } = this.hir;
    const fn = defs.has(owner) ? defs.get(owner) : null;
    return fn?.kind === "fn" && fn.typeParams.includes(id);
  }

  /** The definitions of a module in table order. Type parameters are in the header of their function. */
  module(module: HirModule): void {
    const { w } = this;
    w.enclose(`${module.kind} module ${this.moduleName(module.id)} {`, "}", () => {
      for (const id of module.imports) w.line(`import ${this.moduleName(id)}`);
      for (const [name, def] of module.exports) w.line(`export ${propertyKey(name)} = ${this.body.def(def)}`);
      if (module.init !== null) w.line(`init ${this.body.def(module.init)}`);
      const expected = [...this.hir.defs].filter((def) => isItemOf(def, module)).map((def) => def.id);
      const same = expected.length === module.items.length && expected.every((id, i) => id === module.items[i]);
      if (!same) w.line(`items ${module.items.map((id) => this.body.def(id)).join(", ")}`);
      for (const def of this.hir.defs) {
        if (def.kind === "typeParam" || def.module !== module.id) continue;
        this.def(def);
        w.line();
      }
    });
  }

  def(def: HirDef): void {
    const { w, body } = this;
    switch (def.kind) {
      case "fn":
        return this.fn(def);
      case "global":
        w.write(`${def.exported ? "export " : ""}${def.mutable ? "let" : "const"} ${body.def(def.id)}: ${body.ty(def.ty)}`);
        return;
      case "typeParam":
        w.write(`type ${this.typeParam(def.id)} of ${body.def(def.owner)}`);
        return;
      case "externFn":
        return this.externFn(def);
      case "externGlobal":
        w.write(`extern ${def.mutable ? "let" : "const"} ${body.def(def.id)}: ${body.ty(def.ty)}`);
        return;
      default:
        return unreachable(def, "HIR definition");
    }
  }

  private entry(entry: HirEntry): string {
    switch (entry.kind) {
      case "app":
        return `app ${this.body.def(entry.component)} in ${this.moduleName(entry.module)}`;
      case "headless":
        return `headless ${this.moduleName(entry.module)}`;
      default:
        return unreachable(entry, "program entry");
    }
  }

  private moduleName(id: ModuleId): string {
    return quote(this.hir.modules.has(id) ? this.hir.modules.get(id).name : `?${id}`);
  }

  private fn(def: HirFnDef): void {
    const { w, body } = this;
    const { role, parent, vue } = def;
    body.fn = def.id;
    const typeParams = def.typeParams.length === 0 ? "" : `<${def.typeParams.map((p) => this.typeParam(p, def.id)).join(", ")}>`;
    const params = def.params.map((p) => body.binding(p.local, "param")).join(", ");
    w.write(`${def.exported ? "export " : ""}${def.async ? "async " : ""}${role} ${body.def(def.id)}${typeParams}(${params}): ${body.result(def.ret)}`);
    if (parent !== null) w.write(` in ${body.def(parent)}`);
    if ((role === "sfc-setup") !== (vue !== null)) w.write(vue === null ? " without macros" : " with macros");
    if (vue === null && def.body.stmts.length === 0) {
      w.write(" {}");
      return;
    }
    w.enclose(" {", "}", () => {
      if (vue !== null) this.sfc(vue);
      body.stmts(def.body.stmts);
    });
  }

  private typeParam(id: DefId, owner: DefId | null = null): string {
    const { defs } = this.hir;
    const def = defs.has(id) ? defs.get(id) : null;
    const param = def?.kind === "typeParam" ? def : null;
    const constraint = param?.constraint ?? null;
    const other = owner !== null && param !== null && param.owner !== owner ? ` (of ${this.body.def(param.owner)})` : "";
    return this.body.def(id) + other + (constraint === null ? "" : ` extends ${this.body.ty(constraint)}`);
  }

  private externFn(def: HirExternFnDef): void {
    const { body } = this;
    const params = def.params.map((p) => `${p.name}: ${body.ty(p.ty)}`).join(", ");
    this.w.write(`extern ${def.async ? "async " : ""}function ${body.def(def.id)}(${params}): ${body.result(def.ret)}`);
  }

  private sfc(info: VueSfcInfo): void {
    const { w, body } = this;
    const value = (expr: HirExpr | null) => {
      if (expr !== null) {
        w.write(" = ");
        body.expr(expr);
      }
      w.line();
    };
    for (const { name, ty, required, absent, default: init } of info.props) {
      w.write(`prop ${propertyKey(name)}${required ? "" : "?"}: ${body.ty(ty)}${absent === "none" ? "" : ` absent ${absent}`}`);
      value(init);
    }
    for (const { event, params } of info.emits) w.line(`emits ${propertyKey(event)}(${params.map((p) => body.ty(p)).join(", ")})`);
    for (const { name, ty, required, default: init } of info.models) {
      w.write(`model ${propertyKey(name)}${required ? "" : "?"}: ${body.ty(ty)}`);
      value(init);
    }
    for (const { name, props } of info.slots) w.line(`slot ${propertyKey(name)}(${props === null ? "" : body.shape(props)})`);
    for (const { name, value: exposed } of info.expose) {
      w.write(`expose ${propertyKey(name)}`);
      value(exposed);
    }
  }
}

/** Whether the module lists the definition: not a type parameter, a nested function or its init function. */
function isItemOf(def: HirDef, module: HirModule): boolean {
  if (def.kind === "typeParam" || def.module !== module.id || def.id === module.init) return false;
  return def.kind !== "fn" || def.parent === null;
}
