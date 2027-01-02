// What a function declares: its locals and labels. Parameters, statements and the arms of
// a `match` declare locals, and a place has a type only when the local it starts from is
// known, so the declarations of a body are collected before its statements are read.

import { unreachable } from "../support/assert.ts";
import { idOf, IndexVec, type LabelId, type MirLocalId } from "../support/ids.ts";
import type { Binding, MatchBind, MatchPattern, MirConst, MirLocal } from "./nodes.ts";
import { type Cursor, isKey } from "./parse-cursor.ts";
import { type ConstParser, isProjectionCall, localNumber } from "./parse-expr.ts";
import type { TypeParser } from "./parse-type.ts";

const PATTERNS = { variant: true, some: true, none: true, const: true, default: true } as const satisfies Record<MatchPattern["kind"], true>;

export class LocalParser {
  /** The locals of the function at the cursor by number. */
  private readonly declared = new Map<MirLocalId, MirLocal>();
  /** One more than the greatest label read so far. */
  labelCount = 0;

  constructor(
    private readonly cursor: Cursor,
    private readonly types: TypeParser,
    private readonly consts: ConstParser,
  ) {}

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
    const optional = binding !== "value" && cursor.takePunct("?");
    const local: MirLocal = { name, ty: this.types.type(), mutable, binding, span: cursor.spanFrom(first), ...(optional ? { optional } : {}) };
    const known = this.declared.get(id);
    if (known === undefined) this.declared.set(id, local);
    else if (known.name !== name || known.ty !== local.ty || known.mutable !== mutable || known.binding !== binding || (known.optional === true) !== optional) {
      cursor.fail(`_${id} is declared in another way before`, at);
    }
    return id;
  }

  pattern(): MatchPattern {
    const { cursor, consts } = this;
    const kind = cursor.choice(PATTERNS, "a pattern");
    switch (kind) {
      case "variant":
        return { kind, name: cursor.name("the name of a variant") };
      case "const":
        return { kind, values: cursor.series((): MirConst => consts.bare().value) };
      case "some":
      case "none":
      case "default":
        return { kind };
      default:
        return unreachable(kind, "pattern");
    }
  }

  /** The `Binds` production, which is left out when the pattern binds nothing. */
  binds(): MatchBind[] {
    const { cursor } = this;
    if (!cursor.takePunct("(")) return [];
    return cursor.list(")", () => {
      // The field comes before "="; a field can have the name `mut` or `_0`.
      if (!cursor.isName() || !cursor.isPunct("=", 1)) return { field: null, local: this.localDecl() };
      const field = cursor.name("the name of a field");
      cursor.punct("=");
      return { field, local: this.localDecl() };
    });
  }

  /** The locals of a `sortBy` after its target. */
  sortLocals(): { readonly a: MirLocalId; readonly b: MirLocalId; readonly result: MirLocalId } {
    const { cursor } = this;
    cursor.punct("(");
    const a = this.localDecl();
    cursor.punct(",");
    const b = this.localDecl();
    cursor.punct(")");
    cursor.punct("->");
    return { a, b, result: this.localDecl() };
  }

  /** Reads every declaration of the body at the cursor and returns to its start. */
  collect(): void {
    const { cursor } = this;
    cursor.at(cursor.position, () => {
      // The index has checked that the braces match.
      for (let depth = 0, lineStart = false; ; ) {
        if (lineStart) this.declarationsOfLine();
        if (cursor.isPunct("{")) depth++;
        if (cursor.isPunct("}") && --depth === 0) return;
        lineStart = cursor.next().kind === "newline";
      }
    });
  }

  /** Stops before the part of the line that declares nothing. */
  private declarationsOfLine(): void {
    const { cursor } = this;
    const token = cursor.peek();
    const word = token.kind === "identifier" ? token.text : "";
    if (isKey(PATTERNS, word)) {
      this.pattern();
      this.binds();
      return;
    }
    switch (word) {
      case "let":
      case "local":
        cursor.next();
        this.localDecl();
        return;
      case "for":
        cursor.next();
        this.label();
        this.localDecl();
        if (cursor.takePunct(",")) this.localDecl();
        return;
      case "unwrap":
        cursor.next();
        this.pattern();
        this.binds();
        return;
      case "sortBy":
        cursor.next();
        this.skipPlace();
        this.sortLocals();
        return;
      default:
        return;
    }
  }

  /** Moves past a place without giving it a type: its locals can be declared further below. */
  private skipPlace(): void {
    const { cursor } = this;
    const local = localNumber(cursor.peek()) !== null;
    if (!local && !["cell", "cap", "static"].some((word) => cursor.isWord(word))) return cursor.expected("a place");
    cursor.next();
    if (!local) this.skipGroup();
    for (;;) {
      if (cursor.isPunct("[")) this.skipGroup();
      else if (cursor.takeWord("as")) {
        cursor.next();
        if (cursor.takePunct("::")) cursor.next();
      } else if (cursor.takePunct(".")) {
        const call = isProjectionCall(cursor);
        cursor.next();
        if (call) this.skipGroup();
      } else if (cursor.takePunct("@")) cursor.next();
      else if (!cursor.takePunct("?")) return;
    }
  }

  /** Moves past the bracket at the cursor and its partner, at most to the end of the line. */
  private skipGroup(): void {
    const { cursor } = this;
    let depth = 0;
    do {
      const { kind } = cursor.peek();
      if (kind === "newline" || kind === "end") return;
      if (cursor.isPunct("(") || cursor.isPunct("[")) depth++;
      if (cursor.isPunct(")") || cursor.isPunct("]")) depth--;
      cursor.next();
    } while (depth > 0);
  }

  /** The locals by id. Fails when a number below the greatest one is not declared. */
  table(): IndexVec<MirLocalId, MirLocal> {
    const locals = new IndexVec<MirLocalId, MirLocal>();
    for (let i = 0; i < this.declared.size; i++) {
      const local = this.declared.get(idOf<MirLocalId>(i));
      if (local === undefined) return this.cursor.fail(`the function has ${this.declared.size} locals, but declares no _${i}`);
      locals.push(local);
    }
    return locals;
  }
}
