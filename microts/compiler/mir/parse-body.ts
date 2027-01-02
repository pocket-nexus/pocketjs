// Functions: signatures and statements.

import { type DefId, type FnId, idOf, type IndexVec, type MirLocalId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { CapUse, MatchArm, MirBlock, MirFn, MirLocal, MirStmt, Operand, RetRef } from "./nodes.ts";
import type { Cursor } from "./parse-cursor.ts";
import { ConstParser, ExprParser, localNumber } from "./parse-expr.ts";
import type { RefParser } from "./parse-index.ts";
import { LocalParser } from "./parse-locals.ts";
import type { TypeParser } from "./parse-type.ts";
import { CAP_MODES, FN_ROLES, TRAP_REASONS } from "./parse-words.ts";
import type { PlaceTables } from "./place.ts";

const RET_REFS = { param: true, cap: true } as const satisfies Record<RetRef["kind"], true>;

export class FnParser {
  constructor(
    private readonly cursor: Cursor,
    private readonly refs: RefParser,
    private readonly types: TypeParser,
    private readonly interner: TypeInterner,
    private readonly tables: PlaceTables,
  ) {}

  /** The function whose name is before the cursor. */
  fn(id: FnId): MirFn {
    const { cursor, refs, types, interner } = this;
    const { name, head } = refs.index.fns.sites.get(id);
    const declared = new LocalParser(cursor, types, new ConstParser(cursor, refs, types, interner));
    cursor.punct("(");
    const params = cursor.list(")", () => declared.localDecl());
    cursor.punct("->");
    const ret = types.type();
    this.assignment("role");
    const role = cursor.choice(FN_ROLES, "the role of a function");
    const async = cursor.takeWord("async");
    const retRefAt = cursor.position;
    const retRef = this.option("retref", () => this.retRef());
    const caps = this.option("caps", () => this.caps()) ?? [];
    const labelsAt = cursor.peek(2);
    const labels = this.option("labels", () => cursor.count("the number of labels"));
    const def = this.option("def", () => idOf<DefId>(cursor.count("the id of a definition")));
    const span = cursor.spanFrom(head);
    const hasBody = cursor.isPunct("{");
    if (hasBody) declared.collect();
    const locals = declared.table();
    if (retRef?.kind === "param" && !locals.has(retRef.local)) this.undeclared(retRef.local, retRefAt);
    const body = hasBody ? new StmtParser(cursor, declared, this.expressions(locals)).body() : null;
    cursor.endOfLine();
    const { labelCount } = declared;
    if (labels !== null && labels < labelCount) cursor.fail(`the function uses ${labelCount} labels`, labelsAt);
    return { id, name, role, origin: { def, span }, async, caps, params, ret, retRef, locals, labelCount: labels ?? labelCount, body };
  }

  private expressions(locals: IndexVec<MirLocalId, MirLocal>): ExprParser {
    return new ExprParser(this.cursor, this.refs, this.types, this.interner, this.tables, locals);
  }

  /** Whether the local is a parameter is for the verifier to check. */
  private retRef(): RetRef {
    const { cursor } = this;
    const kind = cursor.choice(RET_REFS, "where the returned reference points");
    cursor.punct("(");
    if (kind === "cap") {
      const cap = this.refs.cap();
      cursor.punct(")");
      return { kind, cap };
    }
    const local = localNumber(cursor.peek());
    if (local === null) return cursor.expected("a parameter such as _0");
    cursor.next();
    cursor.punct(")");
    return { kind, local };
  }

  /** The local is the fifth token of `retref=param(_0)`. */
  private undeclared(local: MirLocalId, retRefAt: number): never {
    return this.cursor.at(retRefAt + 4, () => this.cursor.fail(`the function declares no local _${local}`));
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
    private readonly declared: LocalParser,
    private readonly expr: ExprParser,
  ) {}

  body(): MirBlock {
    return this.block(() => {
      while (this.cursor.takeWord("local")) {
        this.declared.localDecl();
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
    const { cursor, expr, declared } = this;
    const first = cursor.peek();
    const span = () => cursor.spanFrom(first);
    switch (first.kind === "identifier" ? first.text : "") {
      case "let": {
        cursor.next();
        const local = declared.localDecl();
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
        return { kind: "match", exhaustive: cursor.takeWord("exhaustive"), span: span(), scrutinee, arms: this.arms() };
      }
      case "unwrap":
        return this.unwrap(span);
      case "loop": {
        cursor.next();
        const label = declared.label();
        return { kind: "loop", label, span: span(), body: this.block() };
      }
      case "for":
        return this.forLoop(span);
      case "sortBy": {
        cursor.next();
        const target = expr.place();
        return { kind: "sortBy", target, ...declared.sortLocals(), span: span(), body: this.block() };
      }
      case "block": {
        cursor.next();
        const label = cursor.isPunct("{") ? null : declared.label();
        return { kind: "block", label, span: span(), body: this.block() };
      }
      case "break":
        cursor.next();
        return { kind: "break", label: declared.label(), span: span() };
      case "continue":
        cursor.next();
        return { kind: "continue", label: declared.label(), span: span() };
      case "return":
        cursor.next();
        return { kind: "return", value: this.optionalOperand(), span: span() };
      case "trap":
        cursor.next();
        return { kind: "trap", reason: cursor.choice(TRAP_REASONS, "the reason of a trap"), message: this.optionalOperand(), span: span() };
      case "note": {
        cursor.next();
        const shared = cursor.takeWord("shared");
        const id = expr.note();
        cursor.punct("=");
        return { kind: "note", id, shared, place: expr.place(), span: span() };
      }
      case "cell":
      case "cap":
      case "static":
        return this.assign(span);
      default:
        return localNumber(first) === null ? cursor.expected("a statement") : this.assign(span);
    }
  }

  /** The last part of a statement: null at the end of the line. */
  private optionalOperand(): Operand | null {
    return this.cursor.peek().kind === "newline" ? null : this.expr.operand();
  }

  private assign(span: () => MirStmt["span"]): MirStmt {
    const place = this.expr.place();
    this.cursor.punct("=");
    return { kind: "assign", place, value: this.expr.rvalue(), span: span() };
  }

  private unwrap(span: () => MirStmt["span"]): MirStmt {
    const { cursor, declared } = this;
    cursor.word("unwrap");
    const pattern = declared.pattern();
    const binds = declared.binds();
    cursor.punct("=");
    const place = this.expr.place();
    cursor.word("else");
    cursor.word("trap");
    return { kind: "unwrap", place, pattern, binds, trap: cursor.choice(TRAP_REASONS, "the reason of a trap"), span: span() };
  }

  private forLoop(span: () => MirStmt["span"]): MirStmt {
    const { cursor, expr, declared } = this;
    cursor.word("for");
    const label = declared.label();
    const local = declared.localDecl();
    const index = cursor.takePunct(",") ? declared.localDecl() : null;
    cursor.word("in");
    if (index !== null || cursor.isWord("each")) {
      cursor.word("each");
      const source = expr.operand();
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
    const { cursor, declared } = this;
    const arms: MatchArm[] = [];
    cursor.punct("{");
    if (cursor.takePunct("}")) return arms;
    cursor.endOfLine();
    while (!cursor.takePunct("}")) {
      const pattern = declared.pattern();
      const binds = declared.binds();
      cursor.punct("=>");
      arms.push({ pattern, binds, body: this.block() });
      cursor.endOfLine();
    }
    return arms;
  }
}
