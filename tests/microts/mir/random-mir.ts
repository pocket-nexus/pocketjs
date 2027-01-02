// Random MIR programs for the round trip through the text form. Places are well typed
// and every id is in its table; nothing else is sound, and no verifier accepts the result.

import { dep, MirBuilder, via } from "../../../microts/compiler/mir/builder.ts";
import { type CellKind, type DepKey, type DepStep, type DepVia, MIR_PHASES } from "../../../microts/compiler/mir/nodes.ts";
import { CHILD_VIAS, FN_ROLES, HANDLER_SOURCES, REACTION_ROLES, SUM_ORIGINS, UNIT_KINDS } from "../../../microts/compiler/mir/parse-words.ts";
import { type DefId, type FnId, idOf, type ModuleId, type SumId, type TyId, type UnitId } from "../../../microts/compiler/support/ids.ts";
import { type FileId, Span } from "../../../microts/compiler/support/span.ts";
import type { FieldDef, NewtypeUnit } from "../../../microts/compiler/types/defs.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import type { LiteralValue } from "../../../microts/compiler/types/keys.ts";
import { field, literals } from "../types/helpers.ts";
import { BINDINGS, Choices, RandomBody, RandomConst, TEXTS } from "./random-body.ts";
import type { Sample } from "./samples.ts";

const UNITS = ["px", "deg", "ms", "color"] as const satisfies readonly NewtypeUnit[];
/** Union tags: a union takes the first two or more of one row. */
const TAGS: readonly (readonly LiteralValue[])[] = [["one", "two", "three"], [true, false], [1, -2.5, 1e21], [false, 0, "0"]];

/** The same seed gives the same program. */
export function randomMir(seed: number): Sample {
  return new RandomMir(seed).build();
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
    this.pool = [t.i32, t.i32, t.u8, t.i64, t.usize, t.f32, t.f64, t.bool, t.str, t.unit, t.noderef, t.view, t.never, t.error, t.instance()];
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
    const sums: SumId[] = c.list(2, () => b.declareSum(c.name(), c.key(SUM_ORIGINS)));
    pool.push(...sums.map((id) => t.sum(id)));
    const recursive = c.names(2).map((name, i) => ({ name, shape: t.reserveShape({ kind: c.pick(["type", "class", "anonymous-class"] as const), name: c.pick([name, "Source"]), span: Span.of(idOf<FileId>(0), i, i + 1), args: [] }) }));
    pool.push(...recursive.map(({ shape }) => t.object(shape)));
    this.compounds();
    for (let i = c.below(4); i > 0; i--) c.pick([() => this.enum(), () => this.newtype(), () => this.struct(), () => this.union()])();
    this.compounds();
    for (const { name, shape } of recursive) {
      t.defineShape(shape, this.fields());
      b.addStructOf(shape, name, this.boxed(t.shape(shape).declOrder));
    }
    for (const id of sums) b.defineSum(id, c.names(3).map((name) => ({ name, fields: c.names(2).map((name) => ({ name, ty: this.ty(), boxed: c.once(3) })) })));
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
          () => t.unitdata(c.id(this.b.units)),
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
    const def = t.internEnum([c.pick(TEXTS), ...c.list(3, () => c.pick<LiteralValue>([...TEXTS, 0, -1.5, 1e21, 7, true, false]))]);
    this.layoutEnum(def);
    this.pool.push(b.interner.enumOf(def));
  }

  private layoutEnum(def: Parameters<TypeInterner["enumDef"]>[0]): void {
    const { b, c, t } = this;
    if (!b.types.enums.has(def)) b.addEnum({ def, name: c.name(), variantNames: t.enumDef(def).variants.map(() => c.name()) });
  }

  private union(): void {
    const { b, c, t } = this;
    const members = c.pick(TAGS).slice(0, 2 + c.below(2)).map((tag) => {
      const tagTy = literals(t, tag);
      const ty = t.get(tagTy);
      if (ty.kind === "enum") this.layoutEnum(ty.def);
      const shape = t.internShape([field("kind", tagTy), ...this.fields()]);
      if (!b.types.structs.has(shape)) b.addStructOf(shape, c.name());
      return { tag, shape };
    });
    const def = t.internUnion("kind", members);
    if (!b.types.unions.has(def)) this.pool.push(b.addUnion({ def, name: c.name(), variantNames: members.map(({ tag }, i) => (c.once(2) ? String(tag) : `${i} ${c.name()}`)) }));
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
      lexical: b.units.length === 0 || c.once(3) ? null : c.id(b.units),
      storage: c.pick([{ kind: "singleton" }, { kind: "arena" }, { kind: "pool", capacity: c.below(9) }] as const),
      capName: c.name(),
      origin: this.origin(),
    });
    this.pool.push(b.interner.unitref(unit), b.interner.unitdata(unit));
  }

  private signature(): void {
    const { b, c } = this;
    const params = c.list(3, () => ({ name: c.name(), ty: this.ty(), mutable: c.once(3), binding: c.pick(BINDINGS) }));
    const retRef = params.length > 0 && c.once(2) ? ({ kind: "param", index: c.below(params.length) } as const) : ({ kind: "cap", cap: c.id(b.caps) } as const);
    b.declareFn({
      name: c.pick([c.name(), `${c.pick(["a", "call"])}.${c.pick(["b", "Step"])}`]),
      role: b.fns.length === 0 ? "entry" : c.key(FN_ROLES),
      params,
      ret: this.ty(),
      retRef: c.once(2) ? null : retRef,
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
      b.addCell({ name: c.name(), unit: unit(), ty: this.ty(), kind: this.cellKind() });
    }
    const keys = () => c.list(2, () => this.depKey());
    for (let i = c.below(3); i >= 0; i--) {
      const flag = () => c.once(2);
      b.addReaction({
        name: c.name(),
        unit: unit(),
        role: c.key(REACTION_ROLES),
        body: fn(),
        refresh: c.once(2) ? null : fn(),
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
      const kind = c.pick([{ kind: "signal", equals: equals() }, { kind: "memo", reaction: reaction(), equals: equals() }, { kind: "computed", reaction: reaction() }, { kind: "reactionState", reaction: reaction() }] as const);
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
      b.addChild(unit(), { unit: unit(), via: c.key(CHILD_VIAS), controller: c.once(2) ? reaction() : null });
    }
    for (const id of b.units.ids()) b.defineUnit(id, { setup: fn(), dispose: fn() });
  }

  /** A kind that refers to no other table. */
  private cellKind(): CellKind {
    const { c } = this;
    return c.pick<CellKind>([
      { kind: "plain" },
      { kind: "prop" },
      { kind: "node" },
      { kind: "link" },
      { kind: "ref", deep: c.once(2) },
      { kind: "reactive", deep: c.once(2) },
      { kind: "rowItem", storage: c.pick(["lent", "owned"]) },
    ]);
  }

  private depKey(): DepKey {
    const { b, c } = this;
    const from = c.pick<DepVia>([via.self, via.up(1 + c.below(3)), via.singleton, via.dynamic]);
    return dep.key(c.id(b.cells), from, ...c.list(3, () => c.pick<DepStep>([dep.field(c.name()), dep.field("length"), dep.elem, dep.length])));
  }
}
