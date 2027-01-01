// Random MIR programs for the round trip through the text form. Places are well typed
// and every id is in its table; nothing else is sound, and no verifier accepts the result.

import { base, type FnBuilder, MirBuilder, op, proj, rv } from "../../../microts/compiler/mir/builder.ts";
import type {
  AggregateField,
  AggregateKind,
  ConstTree,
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
import { MIR_PHASES } from "../../../microts/compiler/mir/nodes.ts";
import { BINARY_OPS, CLONE_REASONS, FN_ROLES, HANDLER_SOURCES, PARENT_LINKS, REACTION_ROLES, TRAP_REASONS, UNARY_OPS, UNIT_KINDS } from "../../../microts/compiler/mir/parse-words.ts";
import { makePlace } from "../../../microts/compiler/mir/place.ts";
import { isRtOp, RT_OPS } from "../../../microts/compiler/mir/rtops.ts";
import { type AnyId, type DefId, type FnId, idOf, type IndexVec, type MirLocalId, type ModuleId, type SumId, type TyId, type UnitId } from "../../../microts/compiler/support/ids.ts";
import { type FileId, Span } from "../../../microts/compiler/support/span.ts";
import type { FieldDef, NewtypeUnit } from "../../../microts/compiler/types/defs.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { random } from "../support/random.ts";
import { field, literals } from "../types/helpers.ts";
import type { Sample } from "./samples.ts";

/** Few enough to repeat in one table. They hold keywords, punctuation and line breaks. */
const NAMES = [
  "a", "b", "x", "Point", "Circle", "self", "é", "$v", "_", "_0", "_7", "y-z", "with space", "", "a.b", "a.1", "1st", "new\nline", "\u2028", 'q"q', "// c",
  "unit", "mut", "read", "true", "in", "as", "by", "boxed", "optional", "inner", "cell", "enum", "cap", "nan", "i32", "struct", "fn", "state", "*", "#1",
] as const;
const FLOATS = [0, -0, 1, -1, 1.5, -0.25, 1e21, 1e-7, 123456.789, Number.NaN, Infinity, -Infinity, Number.MAX_VALUE, Number.MIN_VALUE] as const;
const TEXTS = ["", "a", "tab\t", "a\nb", "\u2028\u2029", "// not a comment", '"', "\\", "\ud800", "😀"] as const;
const UNITS = ["px", "deg", "ms", "color"] as const satisfies readonly NewtypeUnit[];
const MAX_DEPTH = 3;

/** The same seed gives the same program. */
export function randomMir(seed: number): Sample {
  return new RandomMir(seed).build();
}

/** The choices every part of the generator makes. */
class Choices {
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

class RandomMir {
  private readonly c: Choices;
  private readonly t = new TypeInterner();
  private readonly b: MirBuilder;
  /** Types to choose from. Every nominal type in it gets a layout. */
  private readonly pool: TyId[];

  constructor(seed: number) {
    this.c = new Choices(seed);
    const { t } = this;
    this.b = new MirBuilder(t, this.c.pick(["solid", "vue"]));
    this.pool = [t.i32, t.i32, t.u8, t.i64, t.usize, t.f32, t.f64, t.bool, t.str, t.unit, t.noderef, t.view, t.never, t.error];
  }

  build(): Sample {
    const { b, c, t } = this;
    for (const kind of ["host", "ui", "sched"] as const) if (c.once(2)) b.addCap(c.name(), { kind });
    for (let i = c.below(3); i >= 0; i--) this.unit();
    this.nominalTypes();
    for (let i = 2 + c.below(4); i >= 0; i--) this.signature();
    this.tables();
    for (const fn of b.fns) {
      fn.caps = c.list(2, () => ({ cap: c.id(b.caps), mode: c.pick(["shared", "exclusive"]) }));
      if (fn.role !== "extern") new RandomBody(c, b, this.pool, b.fnBuilder(fn.id)).define();
    }
    const fn = () => (c.once(2) ? null : c.id(b.fns));
    const program = b.finish({ init: c.id(b.fns), unmount: fn(), runReaction: fn(), runHandler: fn(), resumeTask: fn() });
    program.phase = c.pick(MIR_PHASES);
    return { types: t, program };
  }

  private ty(): TyId {
    return this.c.pick(this.pool);
  }

  private nominalTypes(): void {
    const { b, c, t, pool } = this;
    // Ids without a layout: the position of a declaration is not its interner id.
    for (let i = c.below(3); i > 0; i--) t.internShape([field(`unused${i}`, t.i32)]);
    const sums: SumId[] = c.list(2, () => b.declareSum(c.name(), c.pick(["closure-set", "cell-set", "task-state"])));
    pool.push(...sums.map((id) => t.sum(id)));
    const recursive = c.names(2).map((name, i) => ({ name, shape: t.reserveShape({ name, span: Span.of(idOf<FileId>(0), i, i + 1), args: [] }) }));
    pool.push(...recursive.map(({ shape }) => t.object(shape)));
    this.compounds();
    for (let i = c.below(4); i > 0; i--) c.pick([() => this.enum(), () => this.newtype(), () => this.struct(), () => this.union()])();
    this.compounds();
    for (const { name, shape } of recursive) {
      t.defineShape(shape, this.fields());
      b.addStructOf(shape, name, this.boxed(t.shape(shape).declOrder));
    }
    for (const id of sums) b.defineSum(id, c.names(3).map((name) => ({ name, fields: c.names(2).map((name) => ({ name, ty: this.ty() })) })));
  }

  private compounds(): void {
    const { c, t, pool } = this;
    for (let i = 0; i < 6; i++) {
      const ty = this.ty();
      pool.push(
        c.pick([
          () => t.array(ty),
          () => t.option(ty),
          () => t.fixed(ty, c.below(4)),
          () => t.tuple(c.list(3, () => this.ty())),
          () => t.task(ty),
          () => t.cap(c.once(2) ? t.str : t.array(ty), c.below(99)),
          () => t.unitref(c.id(this.b.units)),
        ])(),
      );
    }
  }

  private fields(): FieldDef[] {
    const { c } = this;
    return c.names(4).map((name) => field(name, this.ty(), { optional: c.once(3), readonly: c.once(3) }));
  }

  private boxed(fields: readonly string[]): ReadonlySet<string> {
    return new Set(fields.filter(() => this.c.once(4)));
  }

  private struct(): void {
    const { b, c, t } = this;
    const shape = t.internShape(this.fields());
    if (!b.types.structs.has(shape)) this.pool.push(b.addStructOf(shape, c.name(), this.boxed(t.shape(shape).declOrder)));
  }

  private enum(): void {
    const { b, c, t } = this;
    const def = t.internEnum([c.pick(TEXTS), ...c.list(3, () => c.pick<string | number>([...TEXTS, 0, -1.5, 1e21, 7]))]);
    this.layoutEnum(def);
    this.pool.push(b.interner.enumOf(def));
  }

  private layoutEnum(def: Parameters<TypeInterner["enumDef"]>[0]): void {
    const { b, c, t } = this;
    if (!b.types.enums.has(def)) b.addEnum({ def, name: c.name(), variantNames: t.enumDef(def).variants.map(() => c.name()) });
  }

  private union(): void {
    const { b, c, t } = this;
    const members = ["one", "two", "three"].slice(0, 2 + c.below(2)).map((tag) => {
      const tagTy = literals(t, tag);
      const ty = t.get(tagTy);
      if (ty.kind === "enum") this.layoutEnum(ty.def);
      const shape = t.internShape([field("kind", tagTy), ...this.fields()]);
      if (!b.types.structs.has(shape)) b.addStructOf(shape, c.name());
      return { tag, shape };
    });
    const def = t.internUnion("kind", members);
    if (!b.types.unions.has(def)) this.pool.push(b.addUnion({ def, name: c.name(), variantNames: members.map(({ tag }, i) => (c.once(2) ? tag : `${i} ${c.name()}`)) }));
  }

  private newtype(): void {
    const { b, c, t } = this;
    const source = c.name();
    const def = c.once(2) ? t.internNewtype(source, this.ty()) : t.internNewtype(source, this.ty(), c.pick(UNITS));
    if (!b.types.newtypes.has(def)) this.pool.push(b.addNewtype({ def, name: c.once(2) ? source : c.name() }));
  }

  private origin() {
    return { def: this.c.once(2) ? null : idOf<DefId>(this.c.below(99)), span: Span.of(idOf<FileId>(0), 0, 1) };
  }

  private unit(): void {
    const { b, c } = this;
    const unit = b.declareUnit({
      name: c.name(),
      kind: c.key(UNIT_KINDS),
      parent: b.units.length === 0 ? null : { unit: c.id(b.units), via: c.key(PARENT_LINKS) },
      storage: c.pick([{ kind: "singleton" }, { kind: "arena" }, { kind: "pool", capacity: c.below(9) }] as const),
      capName: c.name(),
      origin: this.origin(),
    });
    this.pool.push(b.interner.unitref(unit));
  }

  private signature(): void {
    const { b, c } = this;
    b.declareFn({
      name: c.pick([c.name(), `${c.pick(["a", "call"])}.${c.pick(["b", "Step"])}`]),
      role: b.fns.length === 0 ? "entry" : c.key(FN_ROLES),
      params: c.list(3, () => ({ name: c.name(), ty: this.ty(), mutable: c.once(3) })),
      ret: this.ty(),
      async: c.once(4),
      origin: this.origin(),
    });
  }

  private tables(): void {
    const { b, c } = this;
    const fn = (): FnId => c.id(b.fns);
    const unit = (): UnitId => c.id(b.units);
    const consts = new RandomConst(c, b, this.pool);
    for (let i = c.below(3); i >= 0; i--) {
      b.addCell({ name: c.name(), unit: unit(), ty: this.ty(), kind: c.pick([{ kind: "plain" }, { kind: "prop" }, { kind: "node" }, { kind: "ref", deep: c.once(2) }]) });
    }
    const keys = () => c.list(2, () => ({ cell: c.id(b.cells), path: c.list(3, () => c.name()) }));
    for (let i = c.below(3); i >= 0; i--) {
      const flag = () => c.once(2);
      b.addReaction({
        name: c.name(),
        unit: unit(),
        role: c.key(REACTION_ROLES),
        body: fn(),
        mayRead: keys(),
        mayWrite: keys(),
        dynamicDeps: flag(),
        info: flag()
          ? { dialect: "solid", firstRun: c.pick(["immediate", "after-setup"]), explicitDeps: flag(), defer: flag() }
          : { dialect: "vue", flush: c.pick(["pre", "post", "sync"]), explicitDeps: flag(), immediate: flag(), once: flag() },
      });
    }
    const equals = () => c.pick([{ kind: "identity" }, { kind: "never" }, { kind: "fn", fn: fn() }] as const);
    const reaction = () => c.id(b.reactions);
    for (let i = c.below(3); i > 0; i--) {
      const kind = c.pick([{ kind: "signal", equals: equals() }, { kind: "memo", reaction: reaction(), equals: equals() }, { kind: "computed", reaction: reaction() }] as const);
      b.addCell({ name: c.name(), unit: unit(), ty: this.ty(), kind });
    }
    for (let i = c.below(3); i >= 0; i--) {
      const task = b.tasks.get(b.addTask({ name: c.name(), unit: unit(), fn: fn(), result: this.ty() }));
      if (b.types.sums.length > 0 && c.once(2)) task.state = c.id(b.types.sums);
      if (c.once(2)) task.cell = c.id(b.cells);
      if (c.once(2)) task.resume = fn();
      b.addHandler({ name: c.name(), unit: unit(), fn: fn(), source: c.key(HANDLER_SOURCES), event: c.pick(TEXTS) });
      b.addStatic({
        name: c.name(),
        ty: this.ty(),
        value: c.once(4) ? { kind: "bytes", path: c.pick(TEXTS) } : { kind: "const", value: consts.tree(0) },
      });
      if (c.once(3)) b.addExtern(idOf<ModuleId>(c.below(9)), c.name(), c.name()).fns.push(...c.list(2, fn));
      b.addExport(c.once(2) ? { kind: "fn", name: c.name(), fn: fn() } : { kind: "state", name: c.name(), cell: c.id(b.cells), writable: c.once(2) });
      b.addChild(unit(), { unit: unit(), via: c.key(PARENT_LINKS), controller: c.once(2) ? reaction() : null });
    }
    for (const id of b.units.ids()) b.defineUnit(id, { setup: fn(), dispose: fn() });
  }
}

class RandomConst {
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

class RandomBody extends RandomConst {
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
    for (const id of f.fn.params) f.fn.locals.get(id).binding = c.pick(["value", "ref", "mut"]);
    for (let i = c.below(4); i > 0; i--) this.local();
    f.define(() => f.push(...this.block(0).stmts));
  }

  private local(): MirLocalId {
    const { c, f } = this;
    const id = f.newLocal(c.name(), this.ty(), { mutable: c.once(3) });
    f.fn.locals.get(id).binding = c.pick(["value", "ref", "mut"]);
    return id;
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
      () => ({ kind: "trap", reason: c.key(TRAP_REASONS), span }),
    ];
    const structured: (() => MirStmt)[] = [
      () => ({ kind: "if", cond: this.operand(0), then: inner(), else: c.once(2) ? null : inner(), span }),
      () => ({ kind: "match", scrutinee: this.place(0), arms: c.list(3, () => ({ pattern: this.pattern(), body: inner() })), span }),
      () => ({ kind: "loop", label: f.newLabel(), body: inner(), span }),
      () => ({ kind: "forRange", label: f.newLabel(), local: this.local(), from: this.operand(0), to: this.operand(0), reverse: c.once(2), body: inner(), span }),
      () => ({ kind: "forEach", label: f.newLabel(), item: this.local(), index: c.once(2) ? null : this.local(), source: this.place(0), body: inner(), span }),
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

  private rvalue(): Rvalue {
    const { c, b } = this;
    const one = () => this.operand(0);
    const some = () => c.list(3, one);
    return c.pick<() => Rvalue>([
      () => rv.use(one()),
      () => rv.unary(c.key(UNARY_OPS), one()),
      () => rv.binary(c.key(BINARY_OPS), one(), one()),
      () => rv.cast(one(), this.ty()),
      () => ({ kind: "aggregate", ty: this.ty(), how: this.aggregateKind(), fields: c.list(3, () => this.aggregateField()) }),
      () => rv.array(this.ty(), some()),
      () => rv.call(c.id(b.fns), some()),
      () => rv.rt(c.pick(Object.keys(RT_OPS).filter(isRtOp)), some(), this.ty(), { tyArgs: c.list(2, () => this.ty()), statics: c.list(2, () => this.rtStatic()) }),
      () => rv.await(this.wait(0)),
      () => rv.ref(this.place(0), c.once(2)),
      () => rv.clone(one(), c.key(CLONE_REASONS)),
    ])();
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
    const instance = () => op.constant({ kind: "singleton" }, t.unitref(unit));
    const starts: (() => { base: PlaceBase; steps: Projection[] })[] = [
      () => ({ base: base.cell(cell, this.operand(depth + 1)), steps: [] }),
      () => ({ base: base.cap(b.units.get(unit).cap), steps: [proj.unit(instance()), proj.cell(cell)] }),
      () => ({ base: base.static(c.id(b.statics)), steps: [] }),
    ];
    const local = () => ({ base: base.local(c.id(f.fn.locals)), steps: [] });
    const { base: start, steps } = (f.fn.locals.length > 0 ? c.pick([...starts, local, local, local, local]) : c.pick(starts))();
    let place = makePlace(env, start, steps);
    while (!c.once(4)) {
      const next = this.steps(place.ty, depth);
      if (next === null) break;
      place = makePlace(env, start, [...place.proj, ...next]);
    }
    return place;
  }

  /** Projections from a value of a type to a part of it; null for a type without parts. */
  private steps(id: TyId, depth: number): Projection[] | null {
    const { c, b } = this;
    const t = b.interner;
    const ty = t.get(id);
    if (t.elementType(id) !== undefined) return [proj.index(depth < MAX_DEPTH && c.once(3) ? this.index() : op.int(c.below(9), c.pick([t.i32, t.usize])))];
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
        return [proj.variant(name), proj.field(c.pick(fields).name)];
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

  /** An integer local when there is one. */
  private index(): Operand {
    const { f, b } = this;
    const t = b.interner;
    const local = [...f.fn.locals.ids()].find((id) => f.fn.locals.get(id).ty === t.i32);
    return local === undefined ? f.i32(0) : f.read(local);
  }
}
