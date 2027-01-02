// Statements and core expressions of the HIR text form. Dialect operations are in
// print-ops.ts.

import { unreachable } from "../support/assert.ts";
import type { DefId, EnumId, LocalId, ShapeId, TyId } from "../support/ids.ts";
import type { Writer } from "../support/writer.ts";
import type { TypeInterner } from "../types/interner.ts";
import { printTy } from "../types/print.ts";
import type {
  HirArrayPart,
  HirAssignOp,
  HirBinaryOp,
  HirBlock,
  HirExpr,
  HirLiteral,
  HirLocalOrigin,
  HirLogicalOp,
  HirObjectPart,
  HirProgram,
  HirStmt,
  HirSwitchClause,
  HirTemplatePart,
  HirUnaryOp,
} from "./nodes.ts";
import { printOp } from "./print-ops.ts";
import { floatText, propertyAccess, propertyKey, quote, templateText } from "./print-text.ts";

export interface HirPrintOptions {
  /**
   * "decls": types on bindings, parameters and results. "all": every expression as
   * `(e : T)` too, and temporaries are told from the variables of the source. Default "decls".
   */
  readonly types?: "decls" | "all";
}

export class BodyPrinter {
  /** The function whose parts are printed; null for a node that is printed alone. */
  fn: DefId | null = null;
  private readonly annotate: boolean;

  constructor(
    private readonly program: HirProgram,
    private readonly types: TypeInterner,
    readonly w: Writer,
    options: HirPrintOptions,
  ) {
    this.annotate = options.types === "all";
  }

  // Names and types

  def(id: DefId): string {
    const { defs } = this.program;
    return `${defs.has(id) ? defs.get(id).name : "?"}@${id}`;
  }

  local(id: LocalId): string {
    const { locals } = this.program;
    return `${locals.has(id) ? locals.get(id).name : "?"}#${id}`;
  }

  /**
   * A local where it is bound; `let` marks one that is written after that. `origin` is the
   * one the position gives: another one, and an owner that is not the function, are printed.
   * A temporary may be in any position, and is marked in the form with every type.
   */
  binding(id: LocalId, origin: HirLocalOrigin): string {
    const { locals } = this.program;
    if (!locals.has(id)) return this.local(id);
    const { mutable, ty, owner, origin: own } = locals.get(id);
    const marks = [...(own === origin || (own === "temp" && !this.annotate) ? [] : [own]), ...(this.fn === null || this.fn === owner ? [] : [`of ${this.def(owner)}`])];
    return `${mutable ? "let " : ""}${this.local(id)}${marks.length === 0 ? "" : ` (${marks.join(", ")})`}: ${this.ty(ty)}`;
  }

  ty(id: TyId): string {
    return printTy(this.types, id, { paramName: (def) => this.def(def) });
  }

  /** The result type of a function. */
  result(id: TyId): string {
    return id === this.types.unit ? "void" : this.ty(id);
  }

  shape(id: ShapeId): string {
    return this.ty(this.types.object(id));
  }

  typeArgs(args: readonly TyId[]): string {
    return args.length === 0 ? "" : `<${args.map((a) => this.ty(a)).join(", ")}>`;
  }

  // Statements

  stmts(stmts: readonly HirStmt[]): void {
    for (const stmt of stmts) {
      this.stmt(stmt);
      this.w.line();
    }
  }

  /** Leaves the last line open. `origin` is that of the variables a `let` declares. */
  stmt(stmt: HirStmt, origin: "let" | "loop" = "let"): void {
    const { w } = this;
    switch (stmt.kind) {
      case "let": {
        const { locals } = this.program;
        const mutable = locals.has(stmt.local) && locals.get(stmt.local).mutable;
        w.write(mutable ? this.binding(stmt.local, origin) : `const ${this.binding(stmt.local, origin)}`);
        if (stmt.init === null) return;
        w.write(" = ");
        return this.expr(stmt.init);
      }
      case "globalInit":
        w.write(`init ${this.def(stmt.def)} = `);
        return this.expr(stmt.value);
      case "expr":
        return this.expr(stmt.expr);
      case "if":
        this.head("if", stmt.cond);
        this.block(stmt.then);
        if (stmt.else === null) return;
        w.write(" else ");
        return this.block(stmt.else);
      case "while":
        this.head("while", stmt.cond);
        return this.block(stmt.body);
      case "doWhile":
        w.write("do ");
        this.block(stmt.body);
        w.write(" while (");
        this.expr(stmt.cond);
        w.write(")");
        return;
      case "for":
        w.write("for (");
        w.join(stmt.init, ", ", (init) => this.stmt(init, "loop"));
        w.write("; ");
        if (stmt.cond !== null) this.expr(stmt.cond);
        w.write("; ");
        if (stmt.step !== null) this.expr(stmt.step);
        w.write(") ");
        return this.block(stmt.body);
      case "forOf":
        w.write(`for (${this.binding(stmt.binder, "binder")} of `);
        this.expr(stmt.iterable);
        w.write(") ");
        return this.block(stmt.body);
      case "switch":
        this.head(stmt.exhaustive ? "switch<exhaustive>" : "switch", stmt.scrutinee);
        w.enclose("{", "}", () => stmt.clauses.forEach((clause) => this.clause(clause)));
        return;
      case "break":
      case "continue":
        w.write(stmt.label === null ? stmt.kind : `${stmt.kind} ${stmt.label}`);
        return;
      case "return":
        w.write("return");
        if (stmt.value === null) return;
        w.write(" ");
        return this.expr(stmt.value);
      case "throw":
        w.write("throw ");
        return this.expr(stmt.value);
      case "block":
        return this.block(stmt.block);
      case "labeled":
        w.write(`${stmt.label}: `);
        return this.stmt(stmt.body);
      default:
        return unreachable(stmt, "HIR statement");
    }
  }

  private head(keyword: string, cond: HirExpr): void {
    this.w.write(`${keyword} (`);
    this.expr(cond);
    this.w.write(") ");
  }

  private block(block: HirBlock): void {
    if (block.stmts.length === 0) this.w.write("{}");
    else this.w.enclose("{", "}", () => this.stmts(block.stmts));
  }

  private clause({ tests, isDefault, body, fallsThrough }: HirSwitchClause): void {
    const { w } = this;
    for (const test of tests) {
      w.write("case ");
      this.expr(test);
      w.write(": ");
    }
    if (isDefault) w.write("default: ");
    this.block(body);
    w.line(fallsThrough ? " fallthrough" : "");
  }

  // Expressions

  expr(expr: HirExpr): void {
    if (!this.annotate) return this.bare(expr);
    this.w.write("(");
    this.bare(expr);
    this.w.write(` : ${this.ty(expr.ty)})`);
  }

  exprs(exprs: readonly HirExpr[]): void {
    this.w.join(exprs, ", ", (expr) => this.expr(expr));
  }

  /** An expression in a position that binds tighter than the operators. */
  private operand(expr: HirExpr): void {
    if (this.annotate || !isOperator(expr)) return this.expr(expr);
    this.w.write("(");
    this.expr(expr);
    this.w.write(")");
  }

  private bare(expr: HirExpr): void {
    const { w } = this;
    switch (expr.kind) {
      case "literal":
        w.write(literalText(expr.value));
        return;
      case "enumLit":
        w.write(`enum${this.contradiction(this.types.enumOf(expr.def), expr.ty)}(${this.variant(expr.def, expr.variant)})`);
        return;
      case "local":
        w.write(this.local(expr.local));
        return;
      case "global":
        w.write(this.def(expr.def));
        return;
      case "fnRef":
        w.write(this.def(expr.def) + this.typeArgs(expr.typeArgs));
        return;
      case "lambda":
        w.write(`lambda(${this.def(expr.def)}${this.typeArgs(expr.typeArgs)})`);
        return;
      case "unary": {
        // `-(1)` negates the literal 1; `-1` is the literal -1.
        const plain = this.annotate || (expr.operand.kind !== "unary" && expr.operand.kind !== "literal");
        w.write(UNARY[expr.op]);
        if (plain) return this.operand(expr.operand);
        w.write("(");
        this.expr(expr.operand);
        w.write(")");
        return;
      }
      case "binary":
        return this.infix(expr.left, BINARY[expr.op], expr.right);
      case "logical":
        return this.infix(expr.left, LOGICAL[expr.op], expr.right);
      case "cond":
        this.operand(expr.cond);
        w.write(" ? ");
        this.operand(expr.then);
        w.write(" : ");
        return this.operand(expr.else);
      case "call":
        this.operand(expr.callee);
        w.write("(");
        this.exprs(expr.args);
        w.write(")");
        return;
      case "intrinsic":
        w.write(`${expr.op}${this.typeArgs(expr.typeArgs)}(`);
        this.exprs(expr.args);
        w.write(")");
        return;
      case "field":
        this.operand(expr.object);
        w.write(propertyAccess(expr.name));
        return;
      case "keyedField":
        this.operand(expr.object);
        w.write(".[");
        this.expr(expr.key);
        w.write("]");
        return;
      case "tupleField":
        this.operand(expr.object);
        w.write(`.${expr.index}`);
        return;
      case "index":
        this.operand(expr.object);
        w.write("[");
        this.expr(expr.index);
        w.write("]");
        return;
      case "optChain":
        w.write("optChain(");
        this.expr(expr.base);
        w.write(`, ${this.binding(expr.binder, "binder")} => `);
        this.expr(expr.body);
        w.write(")");
        return;
      case "object":
        w.write(this.contradiction(this.types.object(expr.shape), expr.ty));
        return this.object(expr.shape, expr.parts);
      case "array":
        w.write("[");
        w.join(expr.parts, ", ", (part) => this.arrayPart(part));
        w.write("]");
        return;
      case "tuple":
        w.write("tuple(");
        this.exprs(expr.elems);
        w.write(")");
        return;
      case "template":
        return this.template(expr.parts);
      case "assign":
        return this.infix(expr.place, assignText(expr.op), expr.value);
      case "coerce":
        w.write(`coerce<${expr.how}>(`);
        this.expr(expr.value);
        w.write(")");
        return;
      case "narrow":
        w.write(`narrow<${expr.how},${expr.proof}>(`);
        this.expr(expr.value);
        w.write(")");
        return;
      case "await":
        w.write("await ");
        return this.operand(expr.value);
      case "seq":
        w.enclose("seq {", "}", () => {
          this.stmts(expr.stmts);
          w.write("=> ");
          this.expr(expr.value);
          w.line();
        });
        return;
      case "error":
        w.write("error");
        return;
      default:
        return printOp(this, expr);
    }
  }

  private infix(left: HirExpr, op: string, right: HirExpr): void {
    this.operand(left);
    this.w.write(` ${op} `);
    this.operand(right);
  }

  private variant(def: EnumId, index: number): string {
    const value = this.types.enumDef(def).variants[index];
    return value === undefined ? `?${index}` : typeof value === "string" ? quote(value) : String(value);
  }

  /** The type a literal builds, when the type of the expression is another one. */
  private contradiction(built: TyId, ty: TyId): string {
    return built === ty ? "" : `<${this.ty(built)}>`;
  }

  /** The name of the shape, when it has one, comes before the braces. */
  private object(shape: ShapeId, parts: readonly HirObjectPart[]): void {
    const { w } = this;
    const name = this.types.shapeNames(shape)[0];
    if (name !== undefined) w.write(`${name} `);
    if (parts.length === 0) {
      w.write("{}");
      return;
    }
    w.write("{ ");
    w.join(parts, ", ", (part) => {
      switch (part.kind) {
        case "field":
          w.write(`${propertyKey(part.name)}: `);
          return this.expr(part.value);
        case "spread":
          w.write("...");
          return this.operand(part.value);
        default:
          return unreachable(part, "object part");
      }
    });
    w.write(" }");
  }

  private arrayPart(part: HirArrayPart): void {
    switch (part.kind) {
      case "item":
        return this.expr(part.value);
      case "spread":
        this.w.write("...");
        return this.operand(part.value);
      default:
        return unreachable(part, "array part");
    }
  }

  /** Also prints the parts of `vue.text`. */
  template(parts: readonly HirTemplatePart[]): void {
    const { w } = this;
    w.write("`");
    for (const part of parts) {
      switch (part.kind) {
        case "text":
          w.write(templateText(part.value));
          break;
        case "expr":
          w.write("${");
          this.expr(part.value);
          w.write("}");
          break;
        default:
          unreachable(part, "template part");
      }
    }
    w.write("`");
  }
}

function literalText(value: HirLiteral): string {
  switch (value.kind) {
    case "bool":
    case "int":
      return String(value.value);
    case "float":
      return floatText(value.value);
    case "str":
      return quote(value.value);
    case "unit":
      return "undefined";
    case "none":
    case "null":
      return value.kind;
    default:
      return unreachable(value, "literal");
  }
}

/** Whether the text of the expression starts or ends with an operand of an operator. */
function isOperator(expr: HirExpr): boolean {
  return (
    expr.kind === "unary" ||
    expr.kind === "binary" ||
    expr.kind === "logical" ||
    expr.kind === "cond" ||
    expr.kind === "assign" ||
    expr.kind === "await"
  );
}

const UNARY: Record<HirUnaryOp, string> = { not: "!", neg: "-", bitNot: "~", isSome: "isSome ", isNull: "isNull ", isUndefined: "isUndefined " };

const BINARY: Record<HirBinaryOp, string> = {
  add: "+",
  sub: "-",
  mul: "*",
  div: "/",
  rem: "%",
  bitAnd: "&",
  bitOr: "|",
  bitXor: "^",
  shl: "<<",
  shr: ">>",
  ushr: ">>>",
  eq: "===",
  ne: "!==",
  lt: "<",
  le: "<=",
  gt: ">",
  ge: ">=",
};

const LOGICAL: Record<HirLogicalOp, string> = { and: "&&", or: "||", coalesce: "??" };

function assignText(op: HirAssignOp): string {
  switch (op) {
    case "set":
      return "=";
    case "concat":
      return "++=";
    case "and":
    case "or":
    case "coalesce":
      return `${LOGICAL[op]}=`;
    default:
      return `${BINARY[op]}=`;
  }
}
