// Operands, places, constants and rvalues.

import { unreachable } from "../support/assert.ts";
import { type IndexVec, idOf, type MirLocalId, type NoteId, type TyId } from "../support/ids.ts";
import type { TypeInterner } from "../types/interner.ts";
import type { Token } from "./lex.ts";
import type {
  AggregateField,
  AggregateKind,
  ConstTree,
  Makes,
  MirConst,
  MirLocal,
  MirWait,
  NotedObject,
  Operand,
  Place,
  PlaceBase,
  Projection,
  RtStatic,
  Rvalue,
} from "./nodes.ts";
import { type Cursor, isKey } from "./parse-cursor.ts";
import type { RefParser } from "./parse-index.ts";
import type { TypeParser } from "./parse-type.ts";
import { BINARY_OPS, CELL_ACCESS, CLONE_REASONS, UNARY_OPS } from "./parse-words.ts";
import { type PlaceTables, typePlace } from "./place.ts";
import { isRtOp, type RtOp } from "./rtops.ts";

const INT_SUFFIXES = { i8: true, i16: true, i32: true, i64: true, u8: true, u16: true, u32: true, u64: true, usize: true } as const;
const FLOAT_SUFFIXES = { f32: true, f64: true } as const;
const POSITIONAL = { struct: true, tuple: true, fixed: true, some: true, newtype: true } as const;
const AGGREGATES = { ...POSITIONAL, union: true, sum: true } as const;
const WAITS = {
  frames: true, after: true, until: true, task: true, join: true, all: true, any: true, flush: true, animation: true, request: true,
} as const satisfies Record<MirWait["kind"], true>;
const RT_STATICS = {
  cell: true, reaction: true, unit: true, task: true, handler: true, fn: true, static: true, name: true, int: true,
} as const satisfies Record<RtStatic["kind"], true>;

const MAKES = { array: true, deep: true, same: true, content: true } as const satisfies Record<Makes["kind"], true>;

/** A constant without an annotation, and its type where its form implies one. */
interface Bare {
  readonly value: MirConst;
  readonly ty: TyId | null;
}

/** Constants: in the table of statics, in patterns and in operands. */
export class ConstParser {
  constructor(
    protected readonly cursor: Cursor,
    protected readonly refs: RefParser,
    protected readonly types: TypeParser,
    protected readonly interner: TypeInterner,
  ) {}

  /** The `Tree` production. */
  tree(): ConstTree {
    const { cursor } = this;
    return cursor.nested(() => {
      const named = cursor.isName() && cursor.isPunct("[", 1);
      if (!named && !cursor.isPunct("[")) return { kind: "scalar", value: this.bare().value };
      const variant = named ? cursor.name("the name of a variant") : null;
      cursor.punct("[");
      return { kind: "aggregate", variant, items: cursor.list("]", () => this.tree()) };
    });
  }

  /** The `Bare` production. */
  bare(): Bare {
    const { cursor, interner } = this;
    const token = cursor.peek();
    if (token.kind === "string" && !cursor.isPunct("::", 1)) return cursor.next(), { value: { kind: "str", value: token.value }, ty: interner.str };
    if (token.kind === "int") return cursor.next(), { value: { kind: "int", value: token.value }, ty: null };
    if (token.kind === "float") return cursor.next(), { value: { kind: "float", value: token.value }, ty: null };
    if (cursor.isPunct("-") && cursor.isWord("inf", 1)) {
      cursor.next();
      cursor.next();
      return { value: { kind: "float", value: -Infinity }, ty: null };
    }
    if (token.kind !== "identifier") return token.kind === "string" ? this.variant() : cursor.expected("a constant");
    switch (token.text) {
      case "true":
      case "false":
        return cursor.next(), { value: { kind: "bool", value: token.text === "true" }, ty: interner.bool };
      case "unit":
        return cursor.next(), { value: { kind: "unit" }, ty: interner.unit };
      case "none":
      case "singleton":
        return cursor.next(), { value: { kind: token.text }, ty: null };
      case "nan":
      case "inf":
        return cursor.next(), { value: { kind: "float", value: token.text === "nan" ? Number.NaN : Infinity }, ty: null };
      case "enum":
        if (!cursor.isPunct("(", 1)) return this.variant();
        cursor.next();
        cursor.next();
        return { value: { kind: "enum", variant: this.closing(")", cursor.count("the position of a variant")) }, ty: null };
      default:
        return this.variant();
    }
  }

  /** `Enum::Variant` */
  private variant(): Bare {
    const { cursor, interner } = this;
    const at = cursor.peek();
    const ty = this.types.type();
    const def = interner.get(ty);
    if (!cursor.isPunct("::")) return cursor.expected('"::" and the name of a variant');
    if (def.kind !== "enum") return cursor.fail(`only an enum has constant variants, not a type of kind "${def.kind}"`, at);
    cursor.next();
    const nameAt = cursor.peek();
    const name = cursor.name("the name of a variant");
    const { name: owner, variantNames } = this.types.nominal.enums.get(def.def);
    const variant = variantNames.indexOf(name);
    if (variant < 0) return cursor.fail(`the enum "${owner}" has no variant "${name}"`, nameAt);
    if (variant !== variantNames.lastIndexOf(name)) return cursor.fail(`the enum "${owner}" has two variants "${name}": write "enum(${variant})" and the type`, nameAt);
    return { value: { kind: "enum", variant }, ty };
  }

  protected closing<T>(mark: ")" | "]" | ">", value: T): T {
    this.cursor.punct(mark);
    return value;
  }
}

/** Everything below a statement of one function. */
export class ExprParser extends ConstParser {
  constructor(
    cursor: Cursor,
    refs: RefParser,
    types: TypeParser,
    interner: TypeInterner,
    private readonly tables: PlaceTables,
    private readonly locals: IndexVec<MirLocalId, MirLocal>,
  ) {
    super(cursor, refs, types, interner);
  }

  // Rvalues

  rvalue(): Rvalue {
    const value = this.plain();
    if (value.kind !== "use" && value.kind !== "aggregate" && value.kind !== "rt") return value;
    const makes = this.makes();
    return makes === null ? value : { ...value, makes };
  }

  private makes(): Makes | null {
    const { cursor } = this;
    if (!cursor.takeWord("makes")) return null;
    const kind = cursor.choice(MAKES, "what the value makes");
    return kind === "same" || kind === "content" ? { kind, note: this.note() } : { kind };
  }

  note(): NoteId {
    this.cursor.punct("@");
    return idOf<NoteId>(this.cursor.count("the number of a note"));
  }

  private plain(): Rvalue {
    const { cursor } = this;
    const token = cursor.peek();
    const word = token.kind === "identifier" ? token.text : "";
    if (isKey(UNARY_OPS, word)) return cursor.next(), { kind: "unary", op: word, value: this.operand() };
    if (isKey(BINARY_OPS, word)) {
      cursor.next();
      const left = this.operand();
      cursor.punct(",");
      return { kind: "binary", op: word, left, right: this.operand() };
    }
    switch (word) {
      case "cast": {
        cursor.next();
        cursor.punct("<");
        const to = this.closing(">", this.types.type());
        return { kind: "cast", value: this.parenthesized(), to };
      }
      case "make":
        return cursor.next(), this.aggregate();
      case "array": {
        cursor.next();
        cursor.punct("<");
        const elem = this.closing(">", this.types.type());
        cursor.punct("[");
        return { kind: "array", elem, items: cursor.list("]", () => this.operand()) };
      }
      case "call":
        cursor.next();
        return { kind: "call", fn: this.refs.fn(), args: this.args() };
      case "rt":
        return cursor.next(), this.rt();
      case "await":
        return cursor.next(), { kind: "await", wait: this.wait() };
      case "ref": {
        cursor.next();
        const mutable = cursor.takeWord("mut");
        return { kind: "ref", place: this.place(), mutable };
      }
      case "take":
        return cursor.next(), { kind: "take", place: this.place() };
      case "replace": {
        cursor.next();
        const place = this.place();
        cursor.word("with");
        return { kind: "replace", place, value: this.operand() };
      }
      case "clone": {
        cursor.next();
        cursor.punct("[");
        const reason = this.closing("]", cursor.choice(CLONE_REASONS, "the reason of a clone"));
        return { kind: "clone", value: this.parenthesized(), reason };
      }
      default:
        return { kind: "use", value: this.operand() };
    }
  }

  private aggregate(): Rvalue {
    const { cursor } = this;
    const kind = cursor.choice(AGGREGATES, "the kind of an aggregate");
    const ty = this.types.type();
    const how: AggregateKind = isKey(POSITIONAL, kind) ? { kind } : { kind, variant: this.variantName() };
    cursor.punct("{");
    return { kind: "aggregate", ty, how, fields: cursor.list("}", () => this.field()) };
  }

  private variantName(): string {
    this.cursor.punct("::");
    return this.cursor.name("the name of a variant");
  }

  private field(): AggregateField {
    const { cursor } = this;
    if (!cursor.isName() || !cursor.isPunct("=", 1)) return { name: null, value: this.operand() };
    const name = cursor.name("the name of a field");
    cursor.punct("=");
    return { name, value: this.operand() };
  }

  private rt(): Rvalue {
    const { cursor } = this;
    const op = this.rtOp();
    const tyArgs = cursor.takePunct("<") ? cursor.list(">", () => this.types.type()) : [];
    const statics = cursor.takePunct("[") ? cursor.list("]", () => this.rtStatic()) : [];
    const args = this.args();
    cursor.punct(":");
    return { kind: "rt", op, tyArgs, statics, args, ty: this.types.type() };
  }

  private rtOp(): RtOp {
    const { cursor } = this;
    const at = cursor.peek();
    let name = cursor.name("the name of a runtime operation");
    while (cursor.takePunct(".")) name += `.${cursor.name("the name of a runtime operation")}`;
    return isRtOp(name) ? name : cursor.fail(`unknown runtime operation "${name}"`, at);
  }

  private rtStatic(): RtStatic {
    const { cursor, refs } = this;
    const { index } = refs;
    const kind = cursor.choice(RT_STATICS, "a static argument");
    switch (kind) {
      case "cell":
        return { kind, cell: refs.ref(index.cells) };
      case "reaction":
        return { kind, reaction: refs.ref(index.reactions) };
      case "unit":
        return { kind, unit: refs.ref(index.units) };
      case "task":
        return { kind, task: refs.ref(index.tasks) };
      case "handler":
        return { kind, handler: refs.ref(index.handlers) };
      case "fn":
        return { kind, fn: refs.fn() };
      case "static":
        return { kind, static: refs.ref(index.statics) };
      case "name":
        return { kind, value: cursor.string("a string") };
      case "int":
        return { kind, value: cursor.number("a number") };
      default:
        return unreachable(kind, "static argument");
    }
  }

  private wait(): MirWait {
    const { cursor } = this;
    return cursor.nested((): MirWait => {
      const kind = cursor.choice(WAITS, "what to wait for");
      switch (kind) {
        case "frames":
          return { kind, count: this.parenthesized() };
        case "after":
          return { kind, ms: this.parenthesized() };
        case "until":
          return { kind, fn: this.refs.fn(), args: this.args() };
        case "task":
        case "join":
          return { kind, task: this.parenthesized() };
        case "all":
        case "any":
          cursor.punct("(");
          return { kind, members: cursor.list(")", () => this.wait()) };
        case "animation":
          return { kind, animation: this.parenthesized() };
        case "request":
          return { kind, request: this.parenthesized() };
        case "flush":
          return { kind };
        default:
          return unreachable(kind, "wait");
      }
    });
  }

  // Operands

  operand(): Operand {
    const { cursor } = this;
    return cursor.nested((): Operand => {
      if (cursor.takePunct("&")) return { kind: cursor.takeWord("mut") ? "borrowMut" : "borrow", place: this.place() };
      for (const kind of ["read", "copy", "move"] as const) if (cursor.takeWord(kind)) return { kind, place: this.place() };
      return this.constant();
    });
  }

  private parenthesized(): Operand {
    this.cursor.punct("(");
    return this.closing(")", this.operand());
  }

  private args(): Operand[] {
    this.cursor.punct("(");
    return this.cursor.list(")", () => this.operand());
  }

  private constant(): Operand {
    const { cursor, interner } = this;
    const { value, ty } = this.bare();
    if (value.kind === "singleton" && cursor.takePunct("<")) {
      return { kind: "const", value, ty: interner.unitref(this.closing(">", this.refs.ref(this.refs.index.units))) };
    }
    const implied = ty ?? this.suffix(value);
    if (implied !== null && !cursor.isPunct(":")) return { kind: "const", value, ty: implied };
    if (!cursor.takePunct(":")) return cursor.expected("the type of the constant");
    return { kind: "const", value, ty: this.types.type() };
  }

  /** The type directly after a number: `5i32`, `1.5f32`. */
  private suffix({ kind }: MirConst): TyId | null {
    const { cursor, interner } = this;
    const token = cursor.peek();
    if (token.kind !== "identifier" || token.spaced) return null;
    const { text } = token;
    if (kind === "int" && isKey(INT_SUFFIXES, text)) return cursor.next(), interner[text];
    if (kind === "float" && isKey(FLOAT_SUFFIXES, text)) return cursor.next(), interner[text];
    return null;
  }

  // Places

  /** The type comes from the projections, so a place that has none is an error. */
  place(): Place {
    const { cursor, interner, tables, locals } = this;
    const at = cursor.peek();
    const base = this.base();
    const proj: Projection[] = [];
    let of: NotedObject | null = null;
    for (;;) {
      if (of === null && cursor.isPunct("@")) of = { note: this.note(), depth: proj.length };
      const step = this.step();
      if (step === null) break;
      proj.push(step);
    }
    const typed = typePlace({ interner, tables, locals }, base, proj);
    return typed.ok ? { base, proj, ty: typed.ty, ...(of === null ? {} : { of }) } : cursor.fail(typed.message, at);
  }

  private base(): PlaceBase {
    const { cursor, refs } = this;
    const local = localNumber(cursor.peek());
    if (local !== null) return { kind: "local", local: this.local(local) };
    if (cursor.takeWord("cell")) {
      cursor.punct("(");
      const cell = refs.ref(refs.index.cells);
      cursor.punct("@");
      const instance = this.operand();
      const access = cursor.takePunct(",") ? cursor.choice(CELL_ACCESS, "how the cell is accessed") : "tracked";
      return { kind: "cell", cell, instance, access: this.closing(")", access) };
    }
    if (cursor.takeWord("cap")) {
      cursor.punct("(");
      return { kind: "cap", cap: this.closing(")", refs.cap()) };
    }
    if (cursor.takeWord("static")) {
      cursor.punct("(");
      return { kind: "static", static: this.closing(")", refs.ref(refs.index.statics)) };
    }
    return cursor.expected("a place");
  }

  private local(id: MirLocalId): MirLocalId {
    if (!this.locals.has(id)) return this.cursor.fail(`the function declares no local _${id}`);
    this.cursor.next();
    return id;
  }

  /** Null when no projection follows. */
  private step(): Projection | null {
    const { cursor, refs } = this;
    if (cursor.takePunct("?")) return { kind: "some" };
    if (cursor.takePunct("[")) return { kind: "index", index: this.closing("]", this.operand()) };
    if (cursor.takeWord("as")) {
      const name = cursor.name("the name of a variant");
      return cursor.takePunct("::") ? { kind: "variantField", variant: name, field: cursor.name("the name of a field") } : { kind: "variant", name };
    }
    if (!cursor.takePunct(".")) return null;
    if (cursor.peek().kind === "int") return { kind: "tupleField", index: cursor.count("the position of an element") };
    // `inner`, `unit` and `cell` are names of fields unless "(" follows without a blank.
    if (isProjectionCall(cursor)) {
      if (cursor.takeWord("inner")) return cursor.punct("("), this.closing(")", { kind: "inner" });
      if (cursor.takeWord("unit")) return { kind: "unit", instance: this.parenthesized() };
      if (cursor.takeWord("cell")) return cursor.punct("("), { kind: "cell", cell: this.closing(")", refs.ref(refs.index.cells)) };
    }
    return { kind: "field", name: cursor.name("a field or a position") };
  }
}

/** A name with its "(" directly after it; in `sortBy _0.unit (…` the "(" is not a part of the place. */
export function isProjectionCall(cursor: Cursor): boolean {
  return cursor.peek().kind === "identifier" && cursor.isPunct("(", 1) && !cursor.peek(1).spaced;
}

/** The id in `_12`; null for any other token. */
export function localNumber(token: Token): MirLocalId | null {
  if (token.kind !== "identifier" || !token.text.startsWith("_")) return null;
  const digits = token.text.slice(1);
  const id = Number(digits);
  // The text of an id has one form: `_01` and `_1e3` are names.
  return Number.isSafeInteger(id) && id >= 0 && String(id) === digits ? idOf<MirLocalId>(id) : null;
}
