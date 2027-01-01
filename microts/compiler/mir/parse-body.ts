// Functions: signatures, locals and statements.

import { unreachable } from "../support/assert.ts";
import { type DefId, type FnId, idOf, IndexVec, type LabelId, type MirLocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Binding, CapUse, MatchArm, MatchPattern, MirBlock, MirConst, MirFn, MirLocal, MirStmt } from "./nodes.ts";
import type { Cursor } from "./parse-cursor.ts";
import { ExprParser, localNumber } from "./parse-expr.ts";
import type { RefParser } from "./parse-index.ts";
import type { TypeParser } from "./parse-type.ts";
import { CAP_MODES, FN_ROLES, TRAP_REASONS } from "./parse-words.ts";
import type { PlaceTables } from "./place.ts";

const PATTERNS = { variant: true, some: true, none: true, const: true, default: true } as const satisfies Record<MatchPattern["kind"], true>;

export class FnParser {
  /** The locals of the function at the cursor by number, filled before its body is read. */
  private readonly declared = new Map<MirLocalId, MirLocal>();
  private labelCount = 0;

  constructor(
    private readonly cursor: Cursor,
    private readonly refs: RefParser,
    private readonly types: TypeParser,
    private readonly interner: TypeInterner,
    private readonly tables: PlaceTables,
  ) {}

  /** The function whose name is before the cursor. A FnParser reads one. */
  fn(id: FnId): MirFn {
    const { cursor } = this;
    const { name, head } = this.refs.index.fns.sites.get(id);
    cursor.punct("(");
    const params = cursor.list(")", () => this.localDecl());
    cursor.punct("->");
    const ret = this.types.type();
    this.assignment("role");
    const role = cursor.choice(FN_ROLES, "the role of a function");
    const async = cursor.takeWord("async");
    const caps = this.option("caps", () => this.caps()) ?? [];
    const labelsAt = cursor.peek(2);
    const labels = this.option("labels", () => cursor.count("the number of labels"));
    const def = this.option("def", () => idOf<DefId>(cursor.count("the id of a definition")));
    const span = cursor.spanFrom(head);
    const hasBody = cursor.isPunct("{");
    if (hasBody) this.collectLocals();
    const locals = this.locals();
    const body = hasBody ? new StmtParser(cursor, this, this.expressions(locals)).body() : null;
    cursor.endOfLine();
    if (labels !== null && labels < this.labelCount) cursor.fail(`the function uses ${this.labelCount} labels`, labelsAt);
    return { id, name, role, origin: { def, span }, async, caps, params, ret, locals, labelCount: labels ?? this.labelCount, body };
  }

  label(): LabelId {
    const token = this.cursor.peek();
    if (token.kind !== "label") return this.cursor.expected("a label");
    this.cursor.next();
    this.labelCount = Math.max(this.labelCount, token.id + 1);
    return idOf<LabelId>(token.id);
  }

  /**
   * The `LocalDecl` production. A local may be declared again the same way: the verifier
   * rejects that, and a test of the verifier has to be able to write it.
   */
  localDecl(): MirLocalId {
    const { cursor } = this;
    const first = cursor.peek();
    const mutable = cursor.takeWord("mut");
    const at = cursor.peek();
    const id = localNumber(at);
    if (id === null) return cursor.expected("a local such as _0");
    cursor.next();
    cursor.punct(":");
    let name = "";
    if (cursor.isName() && !cursor.peek().spaced) {
      name = cursor.name("the name of the local");
      cursor.punct(":");
    }
    let binding: Binding = "value";
    if (cursor.takePunct("&")) binding = cursor.takeWord("mut") ? "mut" : "ref";
    const local: MirLocal = { name, ty: this.types.type(), mutable, binding, span: cursor.spanFrom(first) };
    const known = this.declared.get(id);
    if (known === undefined) this.declared.set(id, local);
    else if (known.name !== name || known.ty !== local.ty || known.mutable !== mutable || known.binding !== binding) {
      cursor.fail(`_${id} is declared in another way before`, at);
    }
    return id;
  }

  /** Reads every declaration of the body, so that a place can come before the declaration of its local. */
  private collectLocals(): void {
    const { cursor } = this;
    cursor.at(cursor.position, () => {
      // The index has checked that the braces match.
      for (let depth = 0, lineStart = false; ; ) {
        if (lineStart && (cursor.isWord("let") || cursor.isWord("local"))) cursor.next(), this.localDecl();
        else if (lineStart && cursor.isWord("for")) {
          cursor.next();
          this.label();
          this.localDecl();
          if (cursor.takePunct(",")) this.localDecl();
        }
        if (cursor.isPunct("{")) depth++;
        if (cursor.isPunct("}") && --depth === 0) return;
        lineStart = cursor.next().kind === "newline";
      }
    });
  }

  private locals(): IndexVec<MirLocalId, MirLocal> {
    const locals = new IndexVec<MirLocalId, MirLocal>();
    for (let i = 0; i < this.declared.size; i++) {
      const local = this.declared.get(idOf<MirLocalId>(i));
      if (local === undefined) return this.cursor.fail(`the function has ${this.declared.size} locals, but declares no _${i}`);
      locals.push(local);
    }
    return locals;
  }

  private expressions(locals: IndexVec<MirLocalId, MirLocal>): ExprParser {
    return new ExprParser(this.cursor, this.refs, this.types, this.interner, this.tables, locals);
  }

  private caps(): CapUse[] {
    this.cursor.punct("[");
    return this.cursor.list("]", () => ({ cap: this.refs.cap(), mode: this.cursor.choice(CAP_MODES, "the mode of a capability") }));
  }

  private option<T>(word: string, value: () => T): T | null {
    if (!this.cursor.isWord(word)) return null;
    this.assignment(word);
    return value();
  }

  private assignment(word: string): void {
    this.cursor.word(word);
    this.cursor.punct("=");
  }
}

class StmtParser {
  constructor(
    private readonly cursor: Cursor,
    private readonly fn: FnParser,
    private readonly expr: ExprParser,
  ) {}

  body(): MirBlock {
    return this.block(() => {
      while (this.cursor.takeWord("local")) {
        this.fn.localDecl();
        this.cursor.endOfLine();
      }
    });
  }

  /** The `Block` production; `{}` stands for a block without a line. */
  private block(prologue: () => void = () => {}): MirBlock {
    const { cursor } = this;
    return cursor.nested(() => {
      const stmts: MirStmt[] = [];
      cursor.punct("{");
      if (cursor.takePunct("}")) return { stmts };
      cursor.endOfLine();
      prologue();
      while (!cursor.takePunct("}")) {
        stmts.push(this.stmt());
        cursor.endOfLine();
      }
      return { stmts };
    });
  }

  /** The span is the whole statement, or the text before the first block. */
  private stmt(): MirStmt {
    const { cursor, expr, fn } = this;
    const first = cursor.peek();
    const span = () => cursor.spanFrom(first);
    switch (first.kind === "identifier" ? first.text : "") {
      case "let": {
        cursor.next();
        const local = fn.localDecl();
        const value = cursor.takePunct("=") ? expr.rvalue() : null;
        return { kind: "let", local, value, span: span() };
      }
      case "eval":
        cursor.next();
        return { kind: "eval", value: expr.rvalue(), span: span() };
      case "if": {
        cursor.next();
        const cond = expr.operand();
        const at = span();
        const then = this.block();
        return { kind: "if", cond, then, else: cursor.takeWord("else") ? this.block() : null, span: at };
      }
      case "match": {
        cursor.next();
        const scrutinee = expr.place();
        return { kind: "match", span: span(), scrutinee, arms: this.arms() };
      }
      case "loop": {
        cursor.next();
        const label = fn.label();
        return { kind: "loop", label, span: span(), body: this.block() };
      }
      case "for":
        return this.forLoop(span);
      case "block": {
        cursor.next();
        const label = cursor.isPunct("{") ? null : fn.label();
        return { kind: "block", label, span: span(), body: this.block() };
      }
      case "break":
        cursor.next();
        return { kind: "break", label: fn.label(), span: span() };
      case "continue":
        cursor.next();
        return { kind: "continue", label: fn.label(), span: span() };
      case "return": {
        cursor.next();
        const value = cursor.peek().kind === "newline" ? null : expr.operand();
        return { kind: "return", value, span: span() };
      }
      case "trap":
        cursor.next();
        return { kind: "trap", reason: cursor.choice(TRAP_REASONS, "the reason of a trap"), span: span() };
      case "cell":
      case "cap":
      case "static":
        return this.assign(span);
      default:
        return localNumber(first) === null ? cursor.expected("a statement") : this.assign(span);
    }
  }

  private assign(span: () => MirStmt["span"]): MirStmt {
    const place = this.expr.place();
    this.cursor.punct("=");
    return { kind: "assign", place, value: this.expr.rvalue(), span: span() };
  }

  private forLoop(span: () => MirStmt["span"]): MirStmt {
    const { cursor, expr, fn } = this;
    cursor.word("for");
    const label = fn.label();
    const local = fn.localDecl();
    const index = cursor.takePunct(",") ? fn.localDecl() : null;
    cursor.word("in");
    if (index !== null || cursor.isWord("each")) {
      cursor.word("each");
      const source = expr.place();
      return { kind: "forEach", label, item: local, index, source, span: span(), body: this.block() };
    }
    const reverse = cursor.takeWord("reverse");
    if (!cursor.takeWord("range")) return cursor.expected(reverse ? '"range"' : '"range", "reverse" or "each"');
    cursor.punct("(");
    const from = expr.operand();
    cursor.punct(",");
    const to = expr.operand();
    cursor.punct(")");
    return { kind: "forRange", label, local, from, to, reverse, span: span(), body: this.block() };
  }

  private arms(): MatchArm[] {
    const { cursor } = this;
    const arms: MatchArm[] = [];
    cursor.punct("{");
    if (cursor.takePunct("}")) return arms;
    cursor.endOfLine();
    while (!cursor.takePunct("}")) {
      const pattern = this.pattern();
      cursor.punct("=>");
      arms.push({ pattern, body: this.block() });
      cursor.endOfLine();
    }
    return arms;
  }

  private pattern(): MatchPattern {
    const { cursor, expr } = this;
    const kind = cursor.choice(PATTERNS, "a pattern");
    switch (kind) {
      case "variant":
        return { kind, name: cursor.name("the name of a variant") };
      case "const":
        return { kind, values: cursor.series((): MirConst => expr.bare().value) };
      case "some":
      case "none":
      case "default":
        return { kind };
      default:
        return unreachable(kind, "pattern");
    }
  }
}
