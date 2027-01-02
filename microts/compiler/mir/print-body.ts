import { unreachable } from "../support/assert.ts";
import type { LabelId, MirLocalId, TyId } from "../support/ids.ts";
import { Span } from "../support/span.ts";
import type { Writer } from "../support/writer.ts";
import type { TypeInterner } from "../types/interner.ts";
import type {
  AggregateField,
  AggregateKind,
  Makes,
  MatchBind,
  MatchPattern,
  MirBlock,
  MirConst,
  MirFn,
  MirLocal,
  MirStmt,
  MirWait,
  Operand,
  Place,
  PlaceBase,
  Projection,
  RetRef,
  RtStatic,
  Rvalue,
} from "./nodes.ts";
import { type MirNames, nameText, quote } from "./print-names.ts";
import { typeText } from "./print-type.ts";
import { forEachDeclaredLocal, forEachStmt } from "./walk.ts";

/** Prints functions and everything below them. Expressions are strings, statements go to a Writer. */
export class BodyPrinter {
  constructor(
    private readonly types: TypeInterner,
    private readonly names: MirNames,
    /** Appends the span of each statement as a comment. */
    private readonly spans: boolean,
  ) {}

  type(id: TyId): string {
    return typeText(this.types, this.names, id);
  }

  // Functions

  fn(out: Writer, fn: MirFn): void {
    const params = fn.params.map((p) => this.localDecl(fn, p)).join(", ");
    const head = [`fn ${this.names.fn(fn.id)}(${params}) -> ${this.type(fn.ret)}`, `role=${fn.role}`];
    if (fn.async) head.push("async");
    if (fn.retRef !== null) head.push(`retref=${this.retRef(fn.retRef)}`);
    if (fn.caps.length > 0) head.push(`caps=[${fn.caps.map((use) => `${this.names.cap(use.cap)} ${use.mode}`).join(", ")}]`);
    if (fn.labelCount > 0) head.push(`labels=${fn.labelCount}`);
    if (fn.origin.def !== null) head.push(`def=${fn.origin.def}`);
    const { body } = fn;
    if (body === null) {
      out.line(head.join(" "));
      return;
    }
    out.line(`${head.join(" ")} {`);
    out.block(() => {
      for (const local of undeclaredLocals(fn, body)) out.line(`local ${this.localDecl(fn, local)}`);
      this.stmts(out, fn, body);
    });
    out.line("}");
  }

  private retRef(ret: RetRef): string {
    switch (ret.kind) {
      case "param":
        return `param(_${ret.local})`;
      case "cap":
        return `cap(${this.names.cap(ret.cap)})`;
      default:
        return unreachable(ret, "reference result");
    }
  }

  // Statements

  stmt(out: Writer, fn: MirFn, stmt: MirStmt): void {
    const note = this.spans && !Span.isNone(stmt.span) ? ` // ${stmt.span.file}:${stmt.span.start}-${stmt.span.end}` : "";
    const line = (text: string) => void out.line(text + note);
    const nested = (head: string, body: MirBlock) => {
      line(`${head} {`);
      out.block(() => this.stmts(out, fn, body)).line("}");
    };
    switch (stmt.kind) {
      case "let":
        return line(`let ${this.localDecl(fn, stmt.local)}${stmt.value === null ? "" : ` = ${this.rvalue(stmt.value)}`}`);
      case "assign":
        return line(`${this.place(stmt.place)} = ${this.rvalue(stmt.value)}`);
      case "eval":
        return line(`eval ${this.rvalue(stmt.value)}`);
      case "if": {
        const { else: otherwise } = stmt;
        line(`if ${this.operand(stmt.cond)} {`);
        out.block(() => this.stmts(out, fn, stmt.then));
        if (otherwise !== null) out.line("} else {").block(() => this.stmts(out, fn, otherwise));
        out.line("}");
        return;
      }
      case "match":
        line(`match ${this.place(stmt.scrutinee)}${stmt.exhaustive ? " exhaustive" : ""} {`);
        out.block(() => {
          for (const arm of stmt.arms) {
            out.line(`${this.pattern(arm.pattern, stmt.scrutinee.ty)}${this.binds(fn, arm.binds)} => {`);
            out.block(() => this.stmts(out, fn, arm.body)).line("}");
          }
        });
        out.line("}");
        return;
      case "unwrap": {
        const pattern = this.pattern(stmt.pattern, stmt.place.ty) + this.binds(fn, stmt.binds);
        return line(`unwrap ${pattern} = ${this.place(stmt.place)} else trap ${stmt.trap}`);
      }
      case "loop":
        return nested(`loop ${label(stmt.label)}`, stmt.body);
      case "forRange": {
        const range = `${stmt.reverse ? "reverse " : ""}range(${this.operand(stmt.from)}, ${this.operand(stmt.to)})`;
        return nested(`for ${label(stmt.label)} ${this.localDecl(fn, stmt.local)} in ${range}`, stmt.body);
      }
      case "forEach": {
        const index = stmt.index === null ? "" : `, ${this.localDecl(fn, stmt.index)}`;
        return nested(`for ${label(stmt.label)} ${this.localDecl(fn, stmt.item)}${index} in each ${this.operand(stmt.source)}`, stmt.body);
      }
      case "sortBy": {
        const [a, b, result] = [stmt.a, stmt.b, stmt.result].map((local) => this.localDecl(fn, local));
        return nested(`sortBy ${this.place(stmt.target)} (${a}, ${b}) -> ${result}`, stmt.body);
      }
      case "block":
        return nested(stmt.label === null ? "block" : `block ${label(stmt.label)}`, stmt.body);
      case "break":
        return line(`break ${label(stmt.label)}`);
      case "continue":
        return line(`continue ${label(stmt.label)}`);
      case "return":
        return line(stmt.value === null ? "return" : `return ${this.operand(stmt.value)}`);
      case "trap":
        return line(`trap ${stmt.reason}${stmt.message === null ? "" : ` ${this.operand(stmt.message)}`}`);
      case "note":
        return line(`note ${stmt.shared ? "shared " : ""}@${stmt.id} = ${this.place(stmt.place)}`);
      default:
        return unreachable(stmt, "statement");
    }
  }

  private stmts(out: Writer, fn: MirFn, block: MirBlock): void {
    for (const stmt of block.stmts) this.stmt(out, fn, stmt);
  }

  private pattern(pattern: MatchPattern, scrutinee: TyId): string {
    switch (pattern.kind) {
      case "variant":
        return `variant ${nameText(pattern.name)}`;
      case "const":
        return `const ${pattern.values.map((value) => this.bareConst(value, scrutinee)).join(", ")}`;
      case "some":
      case "none":
      case "default":
        return pattern.kind;
      default:
        return unreachable(pattern, "pattern");
    }
  }

  private binds(fn: MirFn, binds: readonly MatchBind[]): string {
    if (binds.length === 0) return "";
    const items = binds.map(({ field, local }) => (field === null ? "" : `${nameText(field)} = `) + this.localDecl(fn, local));
    return ` (${items.join(", ")})`;
  }

  private localDecl(fn: MirFn, id: MirLocalId): string {
    const { name, ty, mutable, binding, optional }: MirLocal = fn.locals.get(id);
    return `${mutable ? "mut " : ""}_${id}${name === "" ? "" : `:${nameText(name)}`}: ${BINDING_PREFIX[binding]}${optional === true ? "?" : ""}${this.type(ty)}`;
  }

  // Rvalues

  rvalue(value: Rvalue): string {
    switch (value.kind) {
      case "use":
        return this.operand(value.value) + makes(value.makes);
      case "unary":
        return `${value.op} ${this.operand(value.value)}`;
      case "binary":
        return `${value.op} ${this.operand(value.left)}, ${this.operand(value.right)}`;
      case "cast":
        return `cast<${this.type(value.to)}>(${this.operand(value.value)})`;
      case "aggregate":
        return `make ${this.aggregate(value.how, value.ty)} ${this.fields(value.fields)}${makes(value.makes)}`;
      case "array":
        return `array<${this.type(value.elem)}>[${this.operands(value.items)}]`;
      case "call":
        return `call ${this.names.fn(value.fn)}(${this.operands(value.args)})`;
      case "rt": {
        const tyArgs = value.tyArgs.length === 0 ? "" : `<${value.tyArgs.map((ty) => this.type(ty)).join(", ")}>`;
        const statics = value.statics.length === 0 ? "" : `[${value.statics.map((arg) => this.rtStatic(arg)).join(", ")}]`;
        return `rt ${value.op}${tyArgs}${statics}(${this.operands(value.args)}) : ${this.type(value.ty)}${makes(value.makes)}`;
      }
      case "await":
        return `await ${this.wait(value.wait)}`;
      case "ref":
        return `ref ${value.mutable ? "mut " : ""}${this.place(value.place)}`;
      case "take":
        return `take ${this.place(value.place)}`;
      case "replace":
        return `replace ${this.place(value.place)} with ${this.operand(value.value)}`;
      case "clone":
        return `clone[${value.reason}](${this.operand(value.value)})`;
      default:
        return unreachable(value, "rvalue");
    }
  }

  private aggregate(how: AggregateKind, ty: TyId): string {
    switch (how.kind) {
      case "union":
      case "sum":
        return `${how.kind} ${this.type(ty)}::${nameText(how.variant)}`;
      case "struct":
      case "tuple":
      case "fixed":
      case "some":
      case "newtype":
        return `${how.kind} ${this.type(ty)}`;
      default:
        return unreachable(how, "aggregate");
    }
  }

  private fields(fields: readonly AggregateField[]): string {
    if (fields.length === 0) return "{}";
    const items = fields.map(({ name, value }) => (name === null ? "" : `${nameText(name)} = `) + this.operand(value));
    return `{ ${items.join(", ")} }`;
  }

  private rtStatic(arg: RtStatic): string {
    switch (arg.kind) {
      case "cell":
        return `cell ${this.names.cell(arg.cell)}`;
      case "reaction":
        return `reaction ${this.names.reaction(arg.reaction)}`;
      case "unit":
        return `unit ${this.names.unit(arg.unit)}`;
      case "task":
        return `task ${this.names.task(arg.task)}`;
      case "handler":
        return `handler ${this.names.handler(arg.handler)}`;
      case "fn":
        return `fn ${this.names.fn(arg.fn)}`;
      case "static":
        return `static ${this.names.static(arg.static)}`;
      case "name":
        return `name ${quote(arg.value)}`;
      case "int":
        return `int ${arg.value}`;
      default:
        return unreachable(arg, "static argument");
    }
  }

  private wait(wait: MirWait): string {
    switch (wait.kind) {
      case "frames":
        return `frames(${this.operand(wait.count)})`;
      case "after":
        return `after(${this.operand(wait.ms)})`;
      case "until":
        return `until ${this.names.fn(wait.fn)}(${this.operands(wait.args)})`;
      case "task":
      case "join":
        return `${wait.kind}(${this.operand(wait.task)})`;
      case "all":
      case "any":
        return `${wait.kind}(${wait.members.map((member) => this.wait(member)).join(", ")})`;
      case "animation":
        return `animation(${this.operand(wait.animation)})`;
      case "request":
        return `request(${this.operand(wait.request)})`;
      case "flush":
        return "flush";
      default:
        return unreachable(wait, "wait");
    }
  }

  // Operands and places

  operand(operand: Operand): string {
    switch (operand.kind) {
      case "const":
        return this.typedConst(operand.value, operand.ty);
      case "read":
      case "copy":
      case "move":
        return `${operand.kind} ${this.place(operand.place)}`;
      case "borrow":
        return `&${this.place(operand.place)}`;
      case "borrowMut":
        return `&mut ${this.place(operand.place)}`;
      default:
        return unreachable(operand, "operand");
    }
  }

  private operands(list: readonly Operand[]): string {
    return list.map((operand) => this.operand(operand)).join(", ");
  }

  place({ base, proj, of }: Place): string {
    const mark = (depth: number): string => (of !== undefined && of.depth === depth ? `@${of.note}` : "");
    return this.base(base) + mark(0) + proj.map((step, i) => this.step(step) + mark(i + 1)).join("");
  }

  private base(base: PlaceBase): string {
    switch (base.kind) {
      case "local":
        return `_${base.local}`;
      case "cell":
        return `cell(${this.names.cell(base.cell)} @ ${this.operand(base.instance)}${base.access === "tracked" ? "" : `, ${base.access}`})`;
      case "cap":
        return `cap(${this.names.cap(base.cap)})`;
      case "static":
        return `static(${this.names.static(base.static)})`;
      default:
        return unreachable(base, "place base");
    }
  }

  private step(step: Projection): string {
    switch (step.kind) {
      case "field":
        return `.${nameText(step.name)}`;
      case "tupleField":
        return `.${step.index}`;
      case "index":
        return `[${this.operand(step.index)}]`;
      case "variant":
        return ` as ${nameText(step.name)}`;
      case "variantField":
        return ` as ${nameText(step.variant)}::${nameText(step.field)}`;
      case "some":
        return "?";
      case "inner":
        return ".inner()";
      case "unit":
        return `.unit(${this.operand(step.instance)})`;
      case "cell":
        return `.cell(${this.names.cell(step.cell)})`;
      default:
        return unreachable(step, "projection");
    }
  }

  // Constants

  /**
   * A constant together with its type. The type is left out where the form of the
   * constant implies it: `true`, `"text"`, `unit`, `5i32`, `1.5f32`, `Mode::Run`,
   * `singleton<Main>`.
   */
  private typedConst(value: MirConst, id: TyId): string {
    return this.selfTypedConst(value, id) ?? `${this.bareConst(value, null)}:${this.type(id)}`;
  }

  /** Null when the form of the constant does not imply the type. */
  private selfTypedConst(value: MirConst, id: TyId): string | null {
    const ty = this.types.get(id);
    switch (value.kind) {
      case "bool":
      case "str":
      case "unit":
        return ty.kind === value.kind ? this.bareConst(value, id) : null;
      case "int":
        return ty.kind === "int" || ty.kind === "usize" ? `${value.value}${this.type(id)}` : null;
      case "float":
        return ty.kind === "float" && Number.isFinite(value.value) ? floatText(value.value) + this.type(id) : null;
      case "enum":
        return this.variantName(value.variant, id);
      case "singleton":
        return ty.kind === "unitref" ? `singleton<${this.names.unit(ty.unit)}>` : null;
      case "none":
        return null;
      default:
        return unreachable(value, "constant");
    }
  }

  /** A constant where the context gives the type. `ty` is used for the name of an enum variant. */
  bareConst(value: MirConst, ty: TyId | null): string {
    switch (value.kind) {
      case "bool":
      case "int":
        return String(value.value);
      case "float":
        return floatText(value.value);
      case "str":
        return quote(value.value);
      case "enum":
        return (ty === null ? null : this.variantName(value.variant, ty)) ?? `enum(${value.variant})`;
      case "unit":
      case "none":
      case "singleton":
        return value.kind;
      default:
        return unreachable(value, "constant");
    }
  }

  /** `Enum::Variant`; null when the name does not identify the variant. */
  private variantName(variant: number, id: TyId): string | null {
    const ty = this.types.get(id);
    if (ty.kind !== "enum") return null;
    const name = this.names.enumVariant(ty.def, variant);
    return name === null ? null : `${this.type(id)}::${nameText(name)}`;
  }
}

const BINDING_PREFIX = { value: "", ref: "&", mut: "&mut " } as const satisfies Record<MirLocal["binding"], string>;

function makes(what: Makes | undefined): string {
  if (what === undefined) return "";
  switch (what.kind) {
    case "array":
    case "deep":
      return ` makes ${what.kind}`;
    case "same":
    case "content":
      return ` makes ${what.kind} @${what.note}`;
    default:
      return unreachable(what, "what an rvalue makes");
  }
}

function label(id: LabelId): string {
  return `'l${id}`;
}

/** Always with a "." or an exponent, or one of `nan`, `inf`, `-inf`: never the text of an integer. */
function floatText(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (Object.is(value, -0)) return "-0.0";
  const text = String(value);
  return text.includes(".") || text.includes("e") ? text : `${text}.0`;
}

/** Locals no parameter list and no statement introduces: a pass removed the declaration. */
function undeclaredLocals(fn: MirFn, body: MirBlock): MirLocalId[] {
  const declared = new Set(fn.params);
  forEachStmt(body, (stmt) => forEachDeclaredLocal(stmt, (local) => declared.add(local)));
  return [...fn.locals.ids()].filter((id) => !declared.has(id));
}
