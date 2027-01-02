import { unreachable } from "../support/assert.ts";
import type { Writer } from "../support/writer.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { LiteralValue } from "../types/keys.ts";
import type {
  CapKind,
  CellDef,
  CellEquals,
  CellKind,
  ConstTree,
  DepKey,
  DepStep,
  DepVia,
  EnumLayout,
  ExternModule,
  HandlerDef,
  HostExport,
  MirEntry,
  MirProgram,
  MirStatic,
  NewtypeLayout,
  ReactionDef,
  StructDef,
  SumDef,
  TaskDef,
  UnionLayout,
  UnitDef,
  UnitStorage,
} from "./nodes.ts";
import { NOMINAL_WORDS } from "./parse-words.ts";
import type { BodyPrinter } from "./print-body.ts";
import { type MirNames, nameText, quote } from "./print-names.ts";

/** Prints the program tables. */
export class DeclPrinter {
  constructor(
    private readonly types: TypeInterner,
    private readonly names: MirNames,
    private readonly body: BodyPrinter,
  ) {}

  /** Every table but the functions, one blank line after each table that has entries. */
  program(out: Writer, program: MirProgram): void {
    const { types } = program;
    const group = <T>(entries: Iterable<T>, print: (entry: T) => void) => {
      let count = 0;
      for (const entry of entries) {
        print(entry);
        count++;
      }
      if (count > 0) out.line();
    };
    group(types.structs.values(), (def) => out.line(this.struct(def)));
    group(types.enums.values(), (def) => out.line(this.enum(def)));
    group(types.unions.values(), (def) => out.line(this.union(def)));
    group(types.newtypes.values(), (def) => out.line(this.newtype(def)));
    group(types.sums, (def) => out.line(this.sum(def)));
    group(program.caps, (def) => out.line(`cap ${this.names.cap(def.id)} ${this.capKind(def.kind)}`));
    group(program.units, (def) => this.unit(out, def));
    group(program.cells, (def) => out.line(this.cell(def)));
    group(program.reactions, (def) => this.reaction(out, def));
    group(program.tasks, (def) => out.line(this.task(def)));
    group(program.handlers, (def) => out.line(this.handler(def)));
    group(program.statics, (def) => out.line(this.static(def)));
    group(program.externs, (def) => out.line(this.extern(def)));
    group(program.exports, (def) => out.line(this.export(def)));
    out.line(this.entry(program.entry)).line();
  }

  // Nominal types

  private struct({ shape, name: layout, fields }: StructDef): string {
    const decl = this.types.shapeDecl(shape);
    const defined = this.types.isShapeDefined(shape);
    const items = fields.map(({ name, ty, boxed }) => {
      const def = defined ? this.types.fieldOf(shape, name) : undefined;
      const flags = `${boxed ? "boxed " : ""}${def?.readonly ? "readonly " : ""}${def?.optional ? "optional " : ""}`;
      // `x?: never` is stored as unit, like `x?: undefined`, but is another shape.
      const shown = def?.optional && def.ty === this.types.never ? def.ty : ty;
      return `${flags}${nameText(name)}: ${this.body.type(shown)}`;
    });
    const head = decl === undefined ? "struct" : `${NOMINAL_WORDS[decl.kind]} struct`;
    return `${head} ${this.names.structDecl(shape, decl !== undefined)}${sourceName(decl?.name ?? layout, layout)} ${braces(items)}`;
  }

  private enum({ def, variantNames }: EnumLayout): string {
    const { variants } = this.types.enumDef(def);
    const items = variantNames.map((name, i) => {
      const value = variants[i];
      const text = value === undefined ? "" : ` = ${literal(value)}`;
      return nameText(name) + text;
    });
    return `enum ${this.names.enumDecl(def)} ${braces(items)}`;
  }

  private union({ def, variantNames }: UnionLayout): string {
    const { discriminant, variants } = this.types.unionDef(def);
    const items = variantNames.map((name, i) => {
      const member = variants[i];
      return nameText(name) + (member === undefined ? "" : ` = ${literal(member.tag)}: ${this.names.struct(member.shape)}`);
    });
    return `union ${this.names.unionDecl(def)} by ${nameText(discriminant)} ${braces(items)}`;
  }

  private newtype({ def, name }: NewtypeLayout): string {
    const { name: source, base, unit } = this.types.newtype(def);
    return `newtype ${this.names.newtypeDecl(def)}${sourceName(source, name)} = ${this.body.type(base)}${unit === undefined ? "" : ` unit ${unit}`}`;
  }

  private sum({ id, origin, variants }: SumDef): string {
    const items = variants.map(({ name, fields }) => {
      if (fields.length === 0) return nameText(name);
      return `${nameText(name)} ${braces(fields.map((field) => `${field.boxed ? "boxed " : ""}${nameText(field.name)}: ${this.body.type(field.ty)}`))}`;
    });
    return `sum ${this.names.sumDecl(id)} ${origin} ${braces(items)}`;
  }

  // State

  private capKind(kind: CapKind): string {
    switch (kind.kind) {
      case "unit":
        return `unit ${this.names.unit(kind.unit)}`;
      case "extern":
        return `extern ${kind.module}`;
      case "ui":
      case "sched":
      case "host":
        return kind.kind;
      default:
        return unreachable(kind, "capability");
    }
  }

  private unit(out: Writer, unit: UnitDef): void {
    const list = (word: string, items: readonly string[]) => {
      if (items.length > 0) out.line(`${word} ${items.join(", ")}`);
    };
    out.line(`unit ${this.names.unit(unit.id)} {`).block(() => {
      out.line(`kind ${unit.kind}`);
      if (unit.lexical !== null) out.line(`lexical ${this.names.unit(unit.lexical)}`);
      if (unit.link !== null) out.line(`link ${this.names.cell(unit.link)}`);
      out.line(`storage ${storageText(unit.storage)}`).line(`cap ${this.names.cap(unit.cap)}`);
      list("cells", unit.cells.map((id) => this.names.cell(id)));
      list("reactions", unit.reactions.map((id) => this.names.reaction(id)));
      list("tasks", unit.tasks.map((id) => this.names.task(id)));
      for (const site of unit.children) {
        const controller = site.controller === null ? "" : ` controller ${this.names.reaction(site.controller)}`;
        out.line(`child ${this.names.unit(site.unit)} via ${site.via}${controller}`);
      }
      out.line(`setup ${this.names.fn(unit.setup)}`).line(`dispose ${this.names.fn(unit.dispose)}`);
      if (unit.origin.def !== null) out.line(`def ${unit.origin.def}`);
    });
    out.line("}");
  }

  private cell(cell: CellDef): string {
    return `cell ${this.names.cell(cell.id)}: ${this.body.type(cell.ty)} unit ${this.names.unit(cell.unit)} kind ${this.cellKind(cell.kind)}`;
  }

  private cellKind(kind: CellKind): string {
    switch (kind.kind) {
      case "signal":
        return `signal(${this.equals(kind.equals)})`;
      case "ref":
      case "reactive":
        return `${kind.kind}(${kind.deep ? "deep" : "shallow"})`;
      case "memo":
        return `memo(${this.names.reaction(kind.reaction)}, ${this.equals(kind.equals)})`;
      case "computed":
        return `computed(${this.names.reaction(kind.reaction)})`;
      case "rowItem":
        return `rowItem(${kind.storage})`;
      case "reactionState":
        return `reactionState(${this.names.reaction(kind.reaction)})`;
      case "plain":
      case "prop":
      case "node":
      case "link":
        return kind.kind;
      default:
        return unreachable(kind, "cell kind");
    }
  }

  private equals(equals: CellEquals): string {
    switch (equals.kind) {
      case "identity":
      case "never":
        return equals.kind;
      case "fn":
        return this.names.fn(equals.fn);
      default:
        return unreachable(equals, "cell equality");
    }
  }

  private reaction(out: Writer, reaction: ReactionDef): void {
    const keys = (word: string, list: readonly DepKey[]) => {
      if (list.length > 0) out.line(`${word} ${list.map((key) => this.depKey(key)).join(", ")}`);
    };
    out.line(`reaction ${this.names.reaction(reaction.id)} {`).block(() => {
      out.line(`unit ${this.names.unit(reaction.unit)}`).line(`role ${reaction.role}`).line(`body ${this.names.fn(reaction.body)}`);
      if (reaction.refresh !== null) out.line(`refresh ${this.names.fn(reaction.refresh)}`);
      keys("reads", reaction.mayRead);
      keys("writes", reaction.mayWrite);
      out.line(`dynamicDeps ${reaction.dynamicDeps}`).line(`info ${infoText(reaction.info)}`);
    });
    out.line("}");
  }

  private depKey({ cell, via, path }: DepKey): string {
    return `${this.names.cell(cell)}@${viaText(via)}${path.map(depStepText).join("")}`;
  }

  private task(task: TaskDef): string {
    const parts = [
      `task ${this.names.task(task.id)} unit ${this.names.unit(task.unit)} fn ${this.names.fn(task.fn)} result ${this.body.type(task.result)}`,
    ];
    if (task.state !== null) parts.push(`state ${this.names.sum(task.state)}`);
    if (task.cell !== null) parts.push(`cell ${this.names.cell(task.cell)}`);
    if (task.resume !== null) parts.push(`resume ${this.names.fn(task.resume)}`);
    return parts.join(" ");
  }

  private handler({ id, unit, fn, source, event }: HandlerDef): string {
    return `handler ${this.names.handler(id)} unit ${this.names.unit(unit)} fn ${this.names.fn(fn)} on ${source} ${quote(event)}`;
  }

  // Statics, externs, exports, entry

  private static({ id, ty, value }: MirStatic): string {
    const text = value.kind === "bytes" ? `bytes ${quote(value.path)}` : `const ${this.constTree(value.value)}`;
    return `static ${this.names.static(id)}: ${this.body.type(ty)} = ${text}`;
  }

  private constTree(tree: ConstTree): string {
    switch (tree.kind) {
      case "scalar":
        return this.body.bareConst(tree.value, null);
      case "aggregate":
        return `${tree.variant === null ? "" : nameText(tree.variant)}[${tree.items.map((item) => this.constTree(item)).join(", ")}]`;
      default:
        return unreachable(tree, "constant tree");
    }
  }

  private extern({ module, name, cap, fns }: ExternModule): string {
    return `extern ${nameText(name)} module ${module} cap ${this.names.cap(cap)} ${braces(fns.map((id) => this.names.fn(id)))}`;
  }

  private export(entry: HostExport): string {
    switch (entry.kind) {
      case "state":
        return `export state ${nameText(entry.name)} = ${this.names.cell(entry.cell)}${entry.writable ? " writable" : ""}`;
      case "fn":
        return `export fn ${nameText(entry.name)} = ${this.names.fn(entry.fn)}`;
      default:
        return unreachable(entry, "export");
    }
  }

  private entry({ init, unmount, runReaction, runHandler, resumeTask }: MirEntry): string {
    const parts = [`entry init=${this.names.fn(init)}`];
    if (unmount !== null) parts.push(`unmount=${this.names.fn(unmount)}`);
    if (runReaction !== null) parts.push(`runReaction=${this.names.fn(runReaction)}`);
    if (runHandler !== null) parts.push(`runHandler=${this.names.fn(runHandler)}`);
    if (resumeTask !== null) parts.push(`resumeTask=${this.names.fn(resumeTask)}`);
    return parts.join(" ");
  }
}

/** The name in the source, where it is not the name of the layout. */
function sourceName(source: string, layout: string): string {
  return source === layout ? "" : ` of ${quote(source)}`;
}

function braces(items: readonly string[]): string {
  return items.length === 0 ? "{}" : `{ ${items.join(", ")} }`;
}

function literal(value: LiteralValue): string {
  return typeof value === "string" ? quote(value) : String(value);
}

function viaText(via: DepVia): string {
  switch (via.kind) {
    case "up":
      return `up(${via.levels})`;
    case "self":
    case "singleton":
    case "dynamic":
      return via.kind;
    default:
      return unreachable(via, "dependency instance");
  }
}

function depStepText(step: DepStep): string {
  switch (step.kind) {
    case "field":
      return `.${nameText(step.name)}`;
    case "elem":
      return "[*]";
    case "length":
      return "[length]";
    default:
      return unreachable(step, "dependency step");
  }
}

function storageText(storage: UnitStorage): string {
  switch (storage.kind) {
    case "singleton":
    case "arena":
      return storage.kind;
    case "pool":
      return `pool(${storage.capacity})`;
    default:
      return unreachable(storage, "unit storage");
  }
}

function infoText(info: ReactionDef["info"]): string {
  switch (info.dialect) {
    case "solid":
      return `solid firstRun=${info.firstRun} explicitDeps=${info.explicitDeps} defer=${info.defer}`;
    case "vue":
      return `vue flush=${info.flush} explicitDeps=${info.explicitDeps} immediate=${info.immediate} once=${info.once}`;
    default:
      return unreachable(info, "reaction info");
  }
}
