// A program with every kind of declaration, statement, rvalue, operand, place,
// constant, wait and static argument. It exists for the printer and the parser: places
// are well typed, but phases and modes are mixed and no verifier accepts it.

import { base, dep, type FnBuilder, MirBuilder, op, proj, rv, via } from "../../../microts/compiler/mir/builder.ts";
import type { CloneReason, MirBinaryOp, MirConst, MirProgram, MirUnaryOp, TrapReason } from "../../../microts/compiler/mir/nodes.ts";
import { makePlace } from "../../../microts/compiler/mir/place.ts";
import { type DefId, type FnId, idOf, type MirLocalId, type ModuleId, type NoteId } from "../../../microts/compiler/support/ids.ts";
import { type FileId, Span } from "../../../microts/compiler/support/span.ts";
import { TypeInterner } from "../../../microts/compiler/types/interner.ts";
import { field, literals, optional, variant } from "../types/helpers.ts";
import type { Sample } from "./samples.ts";

export const UNARY_OPS = ["not", "neg", "bitNot"] as const satisfies readonly MirUnaryOp[];
export const BINARY_OPS = [
  "add", "sub", "mul", "div", "rem", "bitAnd", "bitOr", "bitXor", "shl", "shr", "ushr", "eq", "ne", "lt", "le", "gt", "ge",
] as const satisfies readonly MirBinaryOp[];
export const CLONE_REASONS = [
  "live-after-consume", "borrowed-source", "call-overlap", "loop-carried", "collect-from-borrow", "cell-snapshot", "row-item",
] as const satisfies readonly CloneReason[];
export const TRAP_REASONS = [
  "unreachable", "assert-present", "assert-variant", "narrowing-mismatch", "index-out-of-range", "recursion-limit",
] as const satisfies readonly Exclude<TrapReason, "throw">[];

export function coverageSample(): Sample {
  const types = new TypeInterner();
  return { types, program: new Coverage(types).build() };
}

class Coverage {
  private readonly b: MirBuilder;
  private readonly nominal: ReturnType<typeof nominalTypes>;
  private readonly state: ReturnType<typeof stateTables>;

  constructor(private readonly t: TypeInterner) {
    this.b = new MirBuilder(t, "vue");
    this.nominal = nominalTypes(this.b);
    this.state = stateTables(this.b, this.nominal);
  }

  build(): MirProgram {
    const { b, t } = this;
    const { init, main, effect } = this.state;
    b.addFn(
      {
        name: "statements",
        role: "function",
        params: [{ name: "xs", ty: t.array(t.i32), mutable: true }, { name: "flag", ty: t.bool }],
        ret: t.unit,
        origin: { def: idOf<DefId>(7), span: Span.of(idOf<FileId>(0), 10, 20) },
      },
      (f, xs, flag) => this.statements(f, xs, flag),
    );
    b.addFn({ name: "rvalues", role: "closure", async: true, ret: t.unit }, (f) => this.rvalues(f));
    b.addFn({ name: "places", role: "function", ret: t.unit }, (f) => this.places(f));
    b.addFn({ name: "bindings", role: "dispatch", ret: t.unit }, (f) => this.bindings(f));
    b.addFn({ name: "constants", role: "function", ret: t.unit }, (f) => this.constants(f));
    // A name used twice, and one that is not an identifier.
    b.addFn({ name: "twin", role: "module-init", ret: t.unit }, () => {});
    b.addFn({ name: "refresh", role: "refresh", ret: t.unit }, () => {});
    b.addFn({ name: "start", role: "task-start", ret: t.unit }, () => {});
    b.addFn({ name: "react", role: "reaction", ret: t.unit }, () => {});
    const self = { name: "self", ty: t.instance(), binding: "ref" } as const;
    b.addFn({ name: "lent", role: "function", params: [self], ret: t.instance(), retRef: { kind: "param", index: 0 } }, () => {});
    b.addFn({ name: "stored", role: "function", ret: t.str, retRef: { kind: "cap", cap: b.units.get(this.state.row).cap } }, () => {});
    b.addFn({ name: "twin", role: "task-resume", ret: t.unit }, () => {});
    b.addFn({ name: "no identifier\n", role: "handler", ret: t.unit }, () => {});
    b.units.get(main).children.push({ unit: this.state.row, via: "row", controller: effect });
    return b.finish({ init, unmount: init, runReaction: init, runHandler: init, resumeTask: init });
  }

  private statements(f: FnBuilder, xs: MirLocalId, flag: MirLocalId): void {
    const { t } = this;
    const { mode, shape } = this.nominal;
    const empty = () => {};
    const bare = f.let(t.i32, null);
    f.assign(f.local(bare), rv.use(f.i32(1)));
    f.eval(rv.use(f.read(bare)));
    f.if_(f.read(flag), empty);
    f.if_(f.read(flag), () => f.ret(), empty);
    f.loop((label) => f.continue_(label));
    f.forRange({ name: "down", from: f.i32(-3), to: f.i32(3), reverse: true }, (_i, label) => f.break_(label));
    f.forRange({ name: "up", from: op.int(0, t.usize), to: op.int(9, t.usize) }, empty);
    f.forEach({ item: "x", source: f.read(xs) }, empty);
    f.forEach({ item: "x", binding: "mut", source: op.borrowMut(f.local(xs)), index: { name: "i", ty: t.usize } }, empty);
    f.block((label) => f.break_(label));
    f.scope(() => f.ret(f.unit()));
    for (const reason of TRAP_REASONS) f.trap(reason);
    f.trap("throw", f.str("no value"));

    const note = idOf<NoteId>(3);
    const held = f.local(xs);
    for (const shared of [false, true]) f.push({ kind: "note", id: note, shared, place: held, span: f.span });
    const marked = { ...held, of: { note, depth: 0 } };
    for (const makes of [{ kind: "array" }, { kind: "deep" }, { kind: "same", note }, { kind: "content", note }] as const) {
      f.eval({ kind: "use", value: op.read(marked), makes });
    }

    const some = f.let(t.option(t.i32), null, "some");
    f.match(f.local(some), [
      { pattern: { kind: "some" }, body: empty },
      { pattern: { kind: "none" }, body: empty },
    ]);
    const choice = f.let(shape, null, "choice");
    f.match(f.local(choice), [
      { pattern: { kind: "variant", name: "Circle" }, body: empty },
      { pattern: { kind: "default" }, body: empty },
    ]);
    const m = f.let(mode, null, "m");
    f.match(f.local(m), [{ pattern: { kind: "const", values: [{ kind: "enum", variant: 0 }, { kind: "enum", variant: 1 }] }, body: empty }]);
    f.match(f.local(bare), [{ pattern: { kind: "const", values: [{ kind: "int", value: -1n }, { kind: "int", value: 2n }] }, body: empty }]);

    // A local that no statement declares, and statements with spans.
    f.newLocal("orphan", t.str, { mutable: true });
    f.withSpan(Span.of(idOf<FileId>(1), 3, 9), () => f.ret());
  }

  /** Reference locals, bound payloads and the statements that declare them. */
  private bindings(f: FnBuilder): void {
    const { t } = this;
    const { shape, step, point } = this.nominal;
    const { row, label } = this.state;
    const points = f.let(t.array(point), null, "points", { mutable: true });
    const choice = f.let(shape, null, "choice");
    const callee = f.let(step, null, "callee");
    const some = f.let(t.option(t.str), null, "some");
    const instance = f.let(t.unitref(row), null, "row");
    f.letRef("ref", f.local(points, proj.index(op.int(0, t.usize))), "first");
    const data = f.letRef("mut", f.instance(row, op.copy(f.local(instance))), "data");
    f.eval(rv.take(f.local(data, proj.cell(label))));
    f.eval(rv.replace(f.local(data, proj.cell(label)), f.str("new")));
    f.match(
      f.local(callee),
      [
        {
          pattern: { kind: "variant", name: "add" },
          binds: [{ field: "by", name: "by", mutable: true }, { field: "the next", name: "", binding: "mut" }],
          body: (by) => f.assign(f.local(by), rv.use(f.i32(1))),
        },
        { pattern: { kind: "variant", name: "twice" }, body: () => {} },
      ],
      { exhaustive: true },
    );
    f.match(f.local(some), [{ pattern: { kind: "some" }, binds: [{ name: "text", binding: "ref" }], body: () => {} }]);
    f.unwrap(f.local(choice), { kind: "variant", name: "Circle" }, [{ name: "circle" }], "assert-variant");
    f.unwrap(f.local(some), { kind: "some" }, [], "assert-present");
    f.sortBy({ target: f.local(points), a: "p", b: "q", result: { ty: t.f64, name: "sign", mutable: true } }, (p, q, sign) => {
      f.assign(f.local(sign), rv.cast(op.copy(f.local(p, proj.field("x"))), t.f64));
      f.assign(f.local(sign), rv.cast(op.copy(f.local(q, proj.field("x"))), t.f64));
    });
  }

  private rvalues(f: FnBuilder): void {
    const { t } = this;
    const { px, shape, circle, step, task, point } = this.nominal;
    const { init, main, row, count, effect, load, press, table } = this.state;
    const n = f.let(t.i32, rv.use(f.i32(1)), "n");
    const one = f.read(n);
    const text = f.let(t.str, rv.use(f.str("a\n\"b\" // c")), "text");
    for (const operator of UNARY_OPS) f.eval(rv.unary(operator, one));
    for (const operator of BINARY_OPS) f.eval(rv.binary(operator, one, f.i32(-2)));
    f.eval(rv.cast(one, t.f32));
    f.eval(rv.struct(point, [["x", one], ["y-z", op.none(t.option(t.str))], ["next", op.none(t.option(point))]]));
    const round = f.let(circle, null, "round");
    f.eval(rv.union(shape, "Circle", f.read(round)));
    f.eval(rv.sum(step, "add", [["by", one], ["the next", f.read(f.let(step, null))]]));
    f.eval(rv.sum(step, "twice"));
    f.eval(rv.tuple(t.tuple([t.i32, t.str]), [one, f.read(text)]));
    f.eval(rv.fixed(t.fixed(t.i32, 2), [one, one]));
    f.eval(rv.some(t.option(t.i32), one));
    f.eval(rv.newtype(px, op.float(1, t.f32)));
    f.eval(rv.array(t.i32, [one, one]));
    f.eval(rv.call(init, []));
    f.eval(
      rv.rt("val.default", [], t.unit, {
        tyArgs: [t.array(t.i32), t.fixed(t.i32, 2), t.tuple([]), t.cap(t.str, 8), t.instance(), t.unitdata(row), task, t.noderef, t.view, t.never, t.error, t.u8],
        statics: [
          { kind: "cell", cell: count },
          { kind: "reaction", reaction: effect },
          { kind: "unit", unit: main },
          { kind: "task", task: load },
          { kind: "handler", handler: press },
          { kind: "fn", fn: init },
          { kind: "static", static: table },
          { kind: "name", value: "na me" },
          { kind: "int", value: -4 },
        ],
      }),
    );
    const pending = f.let(task, null, "pending");
    f.eval(rv.await({ kind: "frames", count: one }));
    f.eval(rv.await({ kind: "after", ms: op.float(0.5, t.f64) }));
    f.eval(rv.await({ kind: "until", fn: init, args: [one] }));
    f.eval(rv.await({ kind: "task", task: f.read(pending) }));
    f.eval(rv.await({ kind: "join", task: f.read(pending) }));
    f.eval(rv.await({ kind: "all", members: [{ kind: "flush" }, { kind: "any", members: [] }] }));
    f.eval(rv.await({ kind: "animation", animation: f.read(pending) }));
    f.eval(rv.await({ kind: "request", request: one }));
    const erased = f.let(t.instance(), rv.rt("unit.erase", [f.singleton(main)], t.instance()), "erased");
    f.eval(rv.rt("unit.cast", [f.read(erased)], t.unitref(row), { statics: [{ kind: "unit", unit: row }] }));
    f.eval(rv.ref(f.local(text)));
    f.eval(rv.ref(f.local(text), true));
    for (const reason of CLONE_REASONS) f.eval(rv.clone(op.borrow(f.local(text)), reason));
    f.eval(rv.use(op.copy(f.local(n))));
    f.eval(rv.use(op.move(f.local(text))));
    f.eval(rv.use(op.borrowMut(f.local(text))));
  }

  private places(f: FnBuilder): void {
    const { t, b } = this;
    const { point, pair, step, shape, px } = this.nominal;
    const { main, row, label, count, table } = this.state;
    const i = f.let(t.usize, null, "i");
    const points = f.let(t.array(point), null, "points");
    const instance = f.let(t.unitref(row), null, "row");
    const nested = f.let(t.tuple([pair, t.str]), null, "nested");
    const fn = f.let(step, null, "fn");
    const choice = f.let(shape, null, "choice");
    const width = f.let(px, null, "width");
    const at = proj.index(f.read(i));
    const show = (...places: ReturnType<FnBuilder["local"]>[]) => {
      for (const place of places) f.eval(rv.use(op.read(place)));
    };
    show(
      f.local(points, at, proj.field("y-z"), proj.some),
      f.local(points, proj.index(op.int(0, t.usize)), proj.field("next"), proj.some, proj.field("x")),
      f.local(nested, proj.tupleField(0), proj.tupleField(1)),
      f.local(fn, proj.variantField("add", "by")),
      f.local(choice, proj.variant("Circle"), proj.field("radius")),
      f.local(width, proj.inner),
      f.local(fn, proj.variantField("add", "the next"), proj.variantField("add", "by")),
      f.cell(count, f.singleton(main), "tracked"),
      f.cell(count, f.singleton(main), "untracked"),
      f.cell(label, f.read(instance), "raw"),
      f.stored(label, op.copy(f.local(instance))),
      f.static(table, proj.index(f.read(i))),
      makePlace({ interner: t, tables: b, locals: f.fn.locals }, base.cell(label, op.int(0, t.unitref(row)), "tracked")),
    );
  }

  private constants(f: FnBuilder): void {
    const { t } = this;
    const { mode, flagged, px } = this.nominal;
    const show = (value: MirConst, ...tys: (typeof t.i32)[]) => {
      for (const ty of tys) f.eval(rv.use(op.constant(value, ty)));
    };
    show({ kind: "bool", value: true }, t.bool, px);
    show({ kind: "int", value: 2n ** 63n }, t.u64, t.i64, t.usize, px);
    for (const value of [0, -0, 1, 1.5, 1e21, 1e-7, Number.NaN, Infinity, -Infinity]) show({ kind: "float", value }, t.f32);
    show({ kind: "float", value: 2 }, t.f64, px);
    show({ kind: "str", value: "\u2028é" }, t.str, t.cap(t.str, 4));
    show({ kind: "unit" }, t.unit, px);
    show({ kind: "none" }, t.option(t.array(t.str)));
    show({ kind: "enum", variant: 1 }, mode, flagged, t.i32);
    show({ kind: "enum", variant: 9 }, mode);
    show({ kind: "singleton" }, t.unitref(this.state.main), t.i32);
  }
}

function nominalTypes(b: MirBuilder) {
  const t = b.interner;
  const pointShape = t.reserveShape({ kind: "type", name: "Point", span: Span.of(idOf<FileId>(0), 0, 1), args: [] });
  t.defineShape(pointShape, [
    field("x", t.i32, { readonly: true }),
    optional("y-z", t.str),
    optional("next", t.object(pointShape)),
  ]);
  const point = b.addStructOf(pointShape, "Point", new Set(["next"]));
  const circleVariant = variant(t, "circle", field("radius", t.f64));
  const circle = b.addStructOf(circleVariant.shape, "Circle");
  const squareVariant = variant(t, "square");
  b.addStructOf(squareVariant.shape, "view");
  b.addStructOf(t.internShape([]), "Empty");

  const modeDef = t.internEnum(["idle", "run"]);
  const mode = b.addEnum({ def: modeDef, name: "Mode", variantNames: ["Idle", "Run now"] });
  // The same name as a struct, the same name for two variants.
  const flagged = b.addEnum({ def: t.internEnum([0, -1.5]), name: "Circle", variantNames: ["A", "A"] });
  for (const tag of ["circle", "square", true, false]) {
    const ty = t.get(literals(t, tag));
    if (ty.kind === "enum") b.addEnum({ def: ty.def, name: `Tag_${tag}`, variantNames: [String(tag)] });
  }
  const unionDef = t.internUnion("kind", [circleVariant, squareVariant]);
  const shape = b.addUnion({ def: unionDef, name: "Shape", variantNames: ["Circle", "Square"] });
  const px = b.addNewtype({ def: t.internNewtype("Px", t.f32, "px"), name: "Px" });
  b.addNewtype({ def: t.internNewtype("Id", t.i32), name: "UserId" });

  const stepSum = b.declareSum("Step", "closure-set");
  const step = b.defineSum(stepSum, [
    { name: "add", fields: [{ name: "by", ty: t.i32, boxed: false }, { name: "the next", ty: t.sum(stepSum), boxed: true }] },
    { name: "twice", fields: [] },
  ]);
  b.addSum("InputEvent", "input-event", [{ name: "press", fields: [] }]);
  const switches = [variant(t, true, field("level", t.u8)), variant(t, false)];
  for (const { tag, shape } of switches) b.addStructOf(shape, `Switch_${tag}`);
  b.addUnion({ def: t.internUnion("kind", switches), name: "Switch", variantNames: ["On", "Off"] });
  b.addEnum({ def: t.internEnum(["auto", true, 2]), name: "Level", variantNames: ["Auto", "True", "Two"] });
  const cells = b.addSum("Twin", "cell-set", []);
  const taskState = b.addSum("Twin", "task-state", [{ name: "Start", fields: [] }]);
  const pair = t.tuple([t.i32, t.option(t.sum(cells))]);
  return { point, circle, mode, flagged, shape, px, step, taskState, pair, task: t.task(t.i32) };
}

function stateTables(b: MirBuilder, { px, mode, taskState, shape }: ReturnType<typeof nominalTypes>) {
  const t = b.interner;
  b.addCap("ui", { kind: "ui" });
  b.addCap("sched", { kind: "sched" });
  const host = b.addCap("host", { kind: "host" });
  const main = b.declareUnit({ name: "main", kind: "module", lexical: null, storage: { kind: "singleton" } });
  const origin = { def: idOf<DefId>(3), span: Span.of(idOf<FileId>(0), 0, 4) };
  const view = b.declareUnit({ name: "View", kind: "component", lexical: null, storage: { kind: "pool", capacity: 3 }, origin });
  const branch = b.declareUnit({ name: "View", kind: "branch", lexical: view, storage: { kind: "singleton" }, capName: "branch" });
  const row = b.declareUnit({ name: "row", kind: "row", lexical: branch, storage: { kind: "arena" } });
  const slot = b.declareUnit({ name: "slot", kind: "slot", lexical: row, storage: { kind: "arena" } });
  b.addChild(main, { unit: view, via: "child", controller: null });
  b.addChild(view, { unit: branch, via: "branch", controller: null });
  b.addChild(row, { unit: slot, via: "slot", controller: null });

  const init = b.addFn({ name: "main.init", role: "entry", ret: t.unit }, (f) => f.ret());
  b.fns.get(init).caps.push({ cap: host, mode: "exclusive" }, { cap: b.units.get(view).cap, mode: "shared" });
  for (const unit of [main, view, branch, row, slot]) {
    const setup = b.addFn({ name: "setup", role: "unit-setup", ret: t.unitref(unit) }, (f) => f.trap("unreachable"));
    const dispose = b.addFn({ name: "dispose", role: "unit-dispose", ret: t.unit }, () => {});
    b.defineUnit(unit, { setup, dispose });
  }

  const count = b.addCell({ name: "count", unit: main, ty: t.i32, kind: { kind: "signal", equals: { kind: "never" } } });
  const label = b.addCell({ name: "label", unit: row, ty: t.str, kind: { kind: "ref", deep: true } });
  b.addCell({ name: "label", unit: slot, ty: shape, kind: { kind: "ref", deep: false } });
  const effect = b.addReaction({
    name: "effect",
    unit: main,
    role: "effect",
    body: init,
    mayRead: [
      dep.key(count, via.self),
      dep.key(label, via.dynamic, dep.field("items"), dep.elem, dep.field("a b")),
      dep.key(label, via.up(2), dep.field("length"), dep.length),
    ],
    mayWrite: [dep.key(count, via.singleton, dep.field("x"))],
    info: { dialect: "vue", flush: "post", explicitDeps: true, immediate: false, once: true },
  });
  const render = b.addReaction({
    name: "r",
    unit: view,
    role: "render",
    body: init,
    dynamicDeps: false,
    info: { dialect: "solid", firstRun: "after-setup", explicitDeps: true, defer: true },
  });
  b.addReaction({ ...b.reactions.get(render), name: "r", role: "region" });
  b.addReaction({ ...b.reactions.get(render), name: "memo", role: "memo", refresh: init });
  b.addCell({ name: "memo", unit: main, ty: t.bool, kind: { kind: "memo", reaction: render, equals: { kind: "fn", fn: init } } });
  b.addCell({ name: "same", unit: main, ty: t.bool, kind: { kind: "signal", equals: { kind: "identity" } } });
  b.addCell({ name: "computed", unit: main, ty: t.bool, kind: { kind: "computed", reaction: effect } });
  b.addCell({ name: "form", unit: main, ty: shape, kind: { kind: "reactive", deep: true } });
  b.addCell({ name: "form", unit: main, ty: shape, kind: { kind: "reactive", deep: false } });
  b.addCell({ name: "item", unit: row, ty: t.str, kind: { kind: "rowItem", storage: "lent" } });
  b.addCell({ name: "item", unit: slot, ty: t.str, kind: { kind: "rowItem", storage: "owned" } });
  b.addCell({ name: "state", unit: main, ty: t.u32, kind: { kind: "reactionState", reaction: effect } });
  const plain = b.addCell({ name: "plain", unit: main, ty: t.sum(taskState), kind: { kind: "plain" } });
  b.addCell({ name: "prop", unit: view, ty: px, kind: { kind: "prop" } });
  b.addCell({ name: "node", unit: view, ty: t.noderef, kind: { kind: "node" } });

  const load = b.addTask({ name: "load", unit: main, fn: init, result: t.i32 });
  const lowered = b.tasks.get(b.addTask({ name: "lowered", unit: main, fn: init, result: t.unit }));
  lowered.state = taskState;
  lowered.cell = plain;
  lowered.resume = init;
  const press = b.addHandler({ name: "onPress", unit: view, fn: init, source: "press", event: "press" });
  b.addHandler({ name: "onAxis", unit: view, fn: init, source: "axis", event: "left stick" });

  const scalar = (value: MirConst) => ({ kind: "scalar", value }) as const;
  const table = b.addStatic({
    name: "table",
    ty: t.fixed(t.i32, 2),
    value: {
      kind: "const",
      value: { kind: "aggregate", variant: null, items: [scalar({ kind: "int", value: 1n }), scalar({ kind: "int", value: -2n })] },
    },
  });
  b.addStatic({
    name: "tree",
    ty: t.array(mode),
    value: {
      kind: "const",
      value: { kind: "aggregate", variant: "none", items: [scalar({ kind: "none" }), scalar({ kind: "enum", variant: 1 }), scalar({ kind: "float", value: 3 })] },
    },
  });
  b.addStatic({ name: "single", ty: t.str, value: { kind: "const", value: scalar({ kind: "str", value: "s" }) } });
  b.addStatic({ name: "icon", ty: t.array(t.u8), value: { kind: "bytes", path: "assets/icon.bin" } });

  const store = b.addExtern(idOf<ModuleId>(2), "store");
  b.declareExternFn(store, { name: "store.load", params: [{ name: "key", ty: t.str }], ret: t.option(t.str) });
  b.addExport({ kind: "state", name: "count", cell: count, writable: true });
  b.addExport({ kind: "state", name: "frozen", cell: count, writable: false });
  b.addExport({ kind: "fn", name: "start", fn: init satisfies FnId });
  return { init, main, row, count, label, effect, load, press, table };
}
