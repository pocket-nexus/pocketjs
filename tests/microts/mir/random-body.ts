// Random constants and function bodies for random-mir.ts.

import { base, type FnBuilder, type MirBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type {
  AggregateField,
  AggregateKind,
  ConstTree,
  Makes,
  MatchBind,
  MatchPattern,
  MirBlock,
  MirConst,
  MirStmt,
  MirWait,
  Operand,
  Place,
  PlaceBase,
  Projection,
  RtStatic,
  Rvalue,
} from "../../../microts/compiler/mir/nodes.ts";
import { BINARY_OPS, CELL_ACCESS, CLONE_REASONS, TRAP_REASONS, UNARY_OPS } from "../../../microts/compiler/mir/parse-words.ts";
import { makePlace } from "../../../microts/compiler/mir/place.ts";
import { isRtOp, RT_OPS } from "../../../microts/compiler/mir/rtops.ts";
import { type AnyId, idOf, type IndexVec, type MirLocalId, type NoteId, type TyId } from "../../../microts/compiler/support/ids.ts";
import { type FileId, Span } from "../../../microts/compiler/support/span.ts";
import { isInteger } from "../../../microts/compiler/types/ty.ts";
import { random } from "../support/random.ts";

/** Few enough to repeat in one table. They hold keywords, punctuation and line breaks. */
const NAMES = [
  "a", "b", "x", "Point", "Circle", "self", "é", "$v", "_", "_0", "_7", "y-z", "with space", "", "a.b", "a.1", "1st", "new\nline", "\u2028", 'q"q', "// c",
  "unit", "mut", "read", "true", "in", "as", "by", "boxed", "optional", "inner", "cell", "enum", "cap", "nan", "i32", "struct", "fn", "state", "*", "#1",
  "length", "tracked", "raw", "with", "exhaustive", "else", "trap", "take", "replace", "instance", "unitdata", "some",
] as const;
const FLOATS = [0, -0, 1, -1, 1.5, -0.25, 1e21, 1e-7, 123456.789, Number.NaN, Infinity, -Infinity, Number.MAX_VALUE, Number.MIN_VALUE] as const;
export const TEXTS = ["", "a", "tab\t", "a\nb", "\u2028\u2029", "// not a comment", '"', "\\", "\ud800", "😀"] as const;
export const BINDINGS = ["value", "ref", "mut"] as const;
const MAX_DEPTH = 3;

/** The choices every part of the generator makes. */
export class Choices {
  readonly below: (bound: number) => number;

  constructor(seed: number) {
    this.below = random(seed);
  }

  /** True once in `n` times. */
  once(n: number): boolean {
    return this.below(n) === 0;
  }

  pick<T>(list: readonly T[]): T {
    const { length } = list;
    if (length === 0) throw new Error("nothing to pick from");
    // The index is below the length; T itself may include undefined.
    return list[this.below(length)] as T;
  }

  key<K extends string>(words: Readonly<Record<K, true>>): K {
    const keys: string[] = Object.keys(words);
    return this.pick(keys.filter((key): key is K => key in words));
  }

  id<I extends AnyId>(table: IndexVec<I, unknown>): I {
    return this.pick([...table.ids()]);
  }

  list<T>(max: number, item: () => T): T[] {
    return Array.from({ length: this.below(max + 1) }, item);
  }

  name(): string {
    return this.pick(NAMES);
  }

  /** Different names. */
  names(max: number): string[] {
    return [...new Set(this.list(max, () => this.name()))];
  }
}

export class RandomConst {
  constructor(
    protected readonly c: Choices,
    protected readonly b: MirBuilder,
    protected readonly pool: readonly TyId[],
  ) {}

  ty(): TyId {
    return this.c.pick(this.pool);
  }

  tree(depth: number): ConstTree {
    const { c } = this;
    if (depth === MAX_DEPTH || c.once(2)) return { kind: "scalar", value: this.value() };
    return { kind: "aggregate", variant: c.once(2) ? null : c.name(), items: c.list(3, () => this.tree(depth + 1)) };
  }

  value(): MirConst {
    const { c } = this;
    return c.pick<() => MirConst>([
      () => ({ kind: "bool", value: c.once(2) }),
      () => ({ kind: "int", value: c.pick([0n, -1n, 7n, 2n ** 63n, -(2n ** 63n)]) }),
      () => ({ kind: "float", value: c.pick(FLOATS) }),
      () => ({ kind: "str", value: c.pick(TEXTS) }),
      () => ({ kind: "unit" }),
      () => ({ kind: "none" }),
      () => ({ kind: "enum", variant: c.below(4) }),
      () => ({ kind: "singleton" }),
    ])();
  }

  constant(): Operand {
    const { interner: t } = this.b;
    const value = this.value();
    // Half of the constants have a type that fits, so that the short forms occur.
    const fitting = { bool: t.bool, int: this.c.pick([t.i32, t.u8, t.usize]), float: this.c.pick([t.f32, t.f64]), str: t.str, unit: t.unit } as const;
    const short = value.kind in fitting && this.c.once(2);
    const ty = short && (value.kind === "bool" || value.kind === "int" || value.kind === "float" || value.kind === "str" || value.kind === "unit") ? fitting[value.kind] : this.ty();
    return op.constant(value, ty);
  }
}

export class RandomBody extends RandomConst {
  constructor(
    c: Choices,
    b: MirBuilder,
    pool: readonly TyId[],
    private readonly f: FnBuilder,
  ) {
    super(c, b, pool);
  }

  define(): void {
    const { c, f } = this;
    // Every place can start from one of these, wherever it stands.
    for (let i = c.below(4); i > 0; i--) this.local();
    f.define(() => f.push(...this.block(0).stmts));
  }

  private local(): MirLocalId {
    const { c, f } = this;
    return f.newLocal(c.name(), this.ty(), { mutable: c.once(3), binding: c.pick(BINDINGS) });
  }

  private block(depth: number): MirBlock {
    return { stmts: this.c.list(depth === 0 ? 8 : 3, () => this.stmt(depth)) };
  }

  private stmt(depth: number): MirStmt {
    const { c, f } = this;
    const span = Span.of(idOf<FileId>(0), 2, 3);
    const inner = () => this.block(depth + 1);
    const simple: (() => MirStmt)[] = [
      () => ({ kind: "let", value: c.once(4) ? null : this.rvalue(), local: this.local(), span }),
      () => ({ kind: "assign", place: this.place(0), value: this.rvalue(), span }),
      () => ({ kind: "eval", value: this.rvalue(), span }),
      () => ({ kind: "break", label: f.newLabel(), span }),
      () => ({ kind: "continue", label: f.newLabel(), span }),
      () => ({ kind: "return", value: c.once(2) ? null : this.operand(0), span }),
      () => ({ kind: "trap", reason: c.key(TRAP_REASONS), message: c.once(2) ? null : this.operand(0), span }),
      () => ({ kind: "note", id: this.note(), shared: c.once(2), place: this.place(0), span }),
      () => ({ kind: "unwrap", place: this.place(0), pattern: this.pattern(), binds: this.binds(), trap: c.key(TRAP_REASONS), span }),
    ];
    const structured: (() => MirStmt)[] = [
      () => ({ kind: "if", cond: this.operand(0), then: inner(), else: c.once(2) ? null : inner(), span }),
      () => ({ kind: "match", scrutinee: this.place(0), exhaustive: c.once(2), arms: c.list(3, () => ({ pattern: this.pattern(), binds: this.binds(), body: inner() })), span }),
      () => ({ kind: "loop", label: f.newLabel(), body: inner(), span }),
      () => ({ kind: "forRange", label: f.newLabel(), local: this.local(), from: this.operand(0), to: this.operand(0), reverse: c.once(2), body: inner(), span }),
      () => ({ kind: "forEach", label: f.newLabel(), item: this.local(), index: c.once(2) ? null : this.local(), source: this.operand(0), body: inner(), span }),
      () => ({ kind: "sortBy", target: this.place(0), a: this.local(), b: this.local(), result: this.local(), body: inner(), span }),
      () => ({ kind: "block", label: c.once(2) ? null : f.newLabel(), body: inner(), span }),
    ];
    return c.pick(depth === MAX_DEPTH ? simple : [...simple, ...structured])();
  }

  private pattern(): MatchPattern {
    const { c } = this;
    return c.pick<MatchPattern>([
      { kind: "variant", name: c.name() },
      { kind: "some" },
      { kind: "none" },
      { kind: "default" },
      { kind: "const", values: [this.value(), ...c.list(2, () => this.value())] },
    ]);
  }

  private binds(): MatchBind[] {
    const { c } = this;
    return c.list(2, () => ({ field: c.once(2) ? null : c.name(), local: this.local() }));
  }

  private rvalue(): Rvalue {
    const { c, b } = this;
    const one = () => this.operand(0);
    const some = () => c.list(3, one);
    return c.pick<() => Rvalue>([
      () => this.made(rv.use(one())),
      () => rv.unary(c.key(UNARY_OPS), one()),
      () => rv.binary(c.key(BINARY_OPS), one(), one()),
      () => rv.cast(one(), this.ty()),
      () => this.made({ kind: "aggregate", ty: this.ty(), how: this.aggregateKind(), fields: c.list(3, () => this.aggregateField()) }),
      () => rv.array(this.ty(), some()),
      () => rv.call(c.id(b.fns), some()),
      () => this.made(rv.rt(c.pick(Object.keys(RT_OPS).filter(isRtOp)), some(), this.ty(), { tyArgs: c.list(2, () => this.ty()), statics: c.list(2, () => this.rtStatic()) })),
      () => rv.await(this.wait(0)),
      () => rv.ref(this.place(0), c.once(2)),
      () => rv.take(this.place(0)),
      () => rv.replace(this.place(0), one()),
      () => rv.clone(one(), c.key(CLONE_REASONS)),
    ])();
  }

  private note(): NoteId {
    return idOf<NoteId>(this.c.below(5));
  }

  /** The value with what JavaScript makes there, one time in four. */
  private made(value: Rvalue): Rvalue {
    const { c } = this;
    if (!c.once(4) || (value.kind !== "use" && value.kind !== "aggregate" && value.kind !== "rt")) return value;
    return { ...value, makes: c.pick<Makes>([{ kind: "array" }, { kind: "deep" }, { kind: "same", note: this.note() }, { kind: "content", note: this.note() }]) };
  }

  private aggregateKind(): AggregateKind {
    const kind = this.c.pick(["struct", "tuple", "fixed", "some", "newtype", "union", "sum"] as const);
    return kind === "union" || kind === "sum" ? { kind, variant: this.c.name() } : { kind };
  }

  private aggregateField(): AggregateField {
    return { name: this.c.once(2) ? null : this.c.name(), value: this.operand(0) };
  }

  private rtStatic(): RtStatic {
    const { c, b } = this;
    return c.pick<RtStatic>([
      { kind: "cell", cell: c.id(b.cells) },
      { kind: "reaction", reaction: c.id(b.reactions) },
      { kind: "unit", unit: c.id(b.units) },
      { kind: "task", task: c.id(b.tasks) },
      { kind: "handler", handler: c.id(b.handlers) },
      { kind: "fn", fn: c.id(b.fns) },
      { kind: "static", static: c.id(b.statics) },
      { kind: "name", value: c.pick(TEXTS) },
      { kind: "int", value: c.pick([0, -4, 12, 1.5]) },
    ]);
  }

  private wait(depth: number): MirWait {
    const { c, b } = this;
    const one = () => this.operand(1);
    const simple: (() => MirWait)[] = [
      () => ({ kind: "frames", count: one() }),
      () => ({ kind: "after", ms: one() }),
      () => ({ kind: "until", fn: c.id(b.fns), args: c.list(2, one) }),
      () => ({ kind: "task", task: one() }),
      () => ({ kind: "join", task: one() }),
      () => ({ kind: "flush" }),
      () => ({ kind: "animation", animation: one() }),
      () => ({ kind: "request", request: one() }),
    ];
    const members = () => c.list(3, () => this.wait(depth + 1));
    const nested: (() => MirWait)[] = [() => ({ kind: "all", members: members() }), () => ({ kind: "any", members: members() })];
    return c.pick(depth === MAX_DEPTH ? simple : [...simple, ...nested])();
  }

  private operand(depth: number): Operand {
    const { c } = this;
    if (depth === MAX_DEPTH || c.once(3) || !this.hasBase()) return this.constant();
    return { kind: c.pick(["read", "copy", "move", "borrow", "borrowMut"]), place: this.place(depth) };
  }

  /** False for a function without locals in a program whose tables are empty: no such program is generated. */
  private hasBase(): boolean {
    return this.f.fn.locals.length > 0 || this.b.cells.length > 0;
  }

  private place(depth: number): Place {
    const { c, b, f } = this;
    const t = b.interner;
    const env = { interner: t, tables: b, locals: f.fn.locals };
    const cell = c.id(b.cells);
    const { unit } = b.cells.get(cell);
    const instance = () => this.atom((ty) => ty === t.unitref(unit)) ?? op.constant(c.once(4) ? this.value() : { kind: "singleton" }, t.unitref(unit));
    const starts: (() => { base: PlaceBase; steps: Projection[] })[] = [
      () => ({ base: base.cell(cell, instance(), c.key(CELL_ACCESS)), steps: [] }),
      () => ({ base: base.cap(b.units.get(unit).cap), steps: [proj.unit(instance()), ...(c.once(4) ? [] : [proj.cell(cell)])] }),
      () => ({ base: base.static(c.id(b.statics)), steps: [] }),
    ];
    const local = () => ({ base: base.local(c.id(f.fn.locals)), steps: [] });
    const { base: start, steps } = (f.fn.locals.length > 0 ? c.pick([...starts, local, local, local, local]) : c.pick(starts))();
    let place = makePlace(env, start, steps);
    while (!c.once(4)) {
      const next = this.steps(place.ty);
      if (next === null) break;
      place = makePlace(env, start, [...place.proj, ...next]);
    }
    return c.once(4) ? { ...place, of: { note: this.note(), depth: c.below(place.proj.length + 1) } } : place;
  }

  /** Projections from a value of a type to a part of it; null for a type without parts. */
  private steps(id: TyId): Projection[] | null {
    const { c, b } = this;
    const t = b.interner;
    const ty = t.get(id);
    if (t.elementType(id) !== undefined) {
      return [proj.index(this.atom((ty) => isInteger(t.get(ty))) ?? op.int(c.below(9), c.pick([t.i32, t.usize])))];
    }
    switch (ty.kind) {
      case "object": {
        const { fields } = b.types.structs.get(ty.shape);
        return fields.length === 0 ? null : [proj.field(c.pick(fields).name)];
      }
      case "union":
        return [proj.variant(c.pick(b.types.unions.get(ty.def).variantNames))];
      case "sum": {
        const variants = b.types.sums.get(ty.def).variants.filter((v) => v.fields.length > 0);
        if (variants.length === 0) return null;
        const { name, fields } = c.pick(variants);
        return [proj.variantField(name, c.pick(fields).name)];
      }
      case "unitdata": {
        const cells = [...b.cells].filter(({ unit }) => unit === ty.unit);
        return cells.length === 0 ? null : [proj.cell(c.pick(cells).id)];
      }
      case "tuple":
        return ty.elems.length === 0 ? null : [proj.tupleField(c.below(ty.elems.length))];
      case "option":
        return [proj.some];
      case "newtype":
        return [proj.inner];
      default:
        return null;
    }
  }

  /** Half of the time the value of a local whose type `accepts`, when there is one. */
  private atom(accepts: (ty: TyId) => boolean): Operand | null {
    const { c, f } = this;
    const fitting = [...f.fn.locals.entries()].filter(([, { ty }]) => accepts(ty));
    if (fitting.length === 0 || c.once(2)) return null;
    const [id] = c.pick(fitting);
    return c.once(2) ? f.read(id) : op.copy(f.local(id));
  }
}
